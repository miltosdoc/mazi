/**
 * Session Router
 *
 * Signing in and out: with a password, with Google, and the one-time code
 * the mobile app exchanges for a session after signing in through a browser.
 */
import type { Express } from "express";
import passport from "passport";
import session from "express-session";
import { userRepo } from "../storage";
import { User } from "@shared/schema";
import { issueMobileAuthCode, consumeMobileAuthCode, sanitizeUser } from "../auth";
import { loginLimiter, sensitiveLimiter } from "../utils/auth-rate-limits";

export function registerSessionRoutes(app: Express): void {
  app.post("/api/login", loginLimiter, (req, res, next) => {
    // Store any returnTo info from the session or request body
    const returnTo = req.body.returnTo || '/feed';

    // Extract client IP and device fingerprint
    const clientIp = (req.ip || req.headers['x-forwarded-for'] || (req.connection as any).remoteAddress) as string;
    const deviceFingerprint = req.body.deviceFingerprint;

    passport.authenticate("local", async (err: Error | null, user: User | false, info: any) => {
      if (err) return next(err);
      if (!user) return res.status(401).json({ message: "Authentication failed" });

      // Check if account is banned
      if (user.accountStatus === 'banned') {
        return res.status(403).send("Ο λογαριασμός σας έχει αποκλειστεί");
      }

      // Update last login IP
      try {
        if (clientIp) {
          await userRepo.updateUserLoginInfo(user.id, { lastLoginIp: clientIp });
        }

        // Log account activity
        await userRepo.createAccountActivity({
          userId: user.id,
          deviceFingerprint: deviceFingerprint || null,
          ipAddress: clientIp || null,
          action: 'login',
          userAgent: req.headers['user-agent'] || null,
        });
      } catch (updateErr) {
        }

      req.login(user, (err) => {
        if (err) return next(err);

        // Store the redirect URL in the session as well, for redundancy
        req.session.returnTo = returnTo;

        // Include returnTo in the response so client can redirect, without leaking sensitive user fields.
        return res.status(200).json({
          ...sanitizeUser(user),
          returnTo: returnTo
        });
      });
    })(req, res, next);
  });

  app.post("/api/logout", (req, res, next) => {
    req.logout((err) => {
      if (err) return next(err);
      res.sendStatus(200);
    });
  });


  // Google OAuth routes
  app.get('/auth/google', (req, res, next) => {
    // Store the returnTo URL in the session
    if (req.query.returnTo) {
      req.session.returnTo = req.query.returnTo as string;
    }
    // The Android app appends mobile=1. The flow starts in the app's webview
    // but Google's callback lands in the system browser — a different cookie
    // jar — so the flag must ride the OAuth state parameter, not the session.
    const state = Buffer.from(JSON.stringify({
      m: req.query.mobile === '1' ? 1 : 0,
      r: typeof req.query.returnTo === 'string' ? req.query.returnTo : '/feed',
    })).toString('base64url');

    passport.authenticate('google', {
      scope: ['profile', 'email'],
      state,
    } as any)(req, res, next);
  });

  app.get('/auth/google/callback', (req, res, next) => {
    passport.authenticate('google', (err: Error | null, user: User | false, info: any) => {
      if (err) {
        return res.redirect('/?error=authentication_failed');
      }

      if (!user) {
        return res.redirect('/?error=authentication_failed');
      }

      req.login(user, (err) => {
        if (err) {
          return res.redirect('/?error=login_failed');
        }

        // The state parameter round-trips through Google and is the only
        // context that survives the webview → system-browser cookie switch.
        let mobileAuth = false;
        let stateReturnTo: string | undefined;
        try {
          const parsed = JSON.parse(Buffer.from(String(req.query.state ?? ''), 'base64url').toString());
          mobileAuth = parsed?.m === 1;
          if (typeof parsed?.r === 'string' && parsed.r.startsWith('/')) stateReturnTo = parsed.r;
        } catch { /* absent or malformed state → normal web flow */ }

        const returnTo = stateReturnTo || req.session.returnTo || '/feed';
        delete req.session.returnTo;

        // Mobile flow: this response renders in the system browser, but the
        // session must reach the app's webview. Hand over a one-time code via
        // the mazi:// deep link, which Android routes back into the app.
        if (mobileAuth) {
          const code = issueMobileAuthCode(user.id, returnTo);
          // Chrome blocks plain 302 redirects to custom schemes without a
          // user gesture, so serve a tiny interstitial: JS tries the deep
          // link immediately and a visible button guarantees a tappable
          // fallback. intent:// is the Chrome-native form of the same link.
          const deepLink = `mazi://auth?code=${code}`;
          const intentLink = `intent://auth?code=${code}#Intent;scheme=mazi;package=gr.mazi.app;end`;
          res.setHeader('Cache-Control', 'no-store');
          return res.send(`<!DOCTYPE html>
<html lang="el">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mazi</title>
  <style>
    body { font-family: -apple-system, Roboto, sans-serif; display: flex; flex-direction: column;
           align-items: center; justify-content: center; min-height: 90vh; gap: 1.5rem; margin: 0; padding: 1rem; text-align: center; }
    a.btn { background: #1d4ed8; color: #fff; padding: 1rem 2.5rem; border-radius: 0.75rem;
            text-decoration: none; font-size: 1.15rem; font-weight: 600; }
    p { color: #555; max-width: 30rem; }
  </style>
</head>
<body>
  <h1>Επιτυχής σύνδεση ✓</h1>
  <p>Επιστρέψτε στην εφαρμογή του Mazi για να συνεχίσετε. / Return to the Mazi app to continue.</p>
  <a class="btn" href="${deepLink}">Άνοιγμα εφαρμογής / Open app</a>
  <script>
    setTimeout(function () { window.location.href = ${JSON.stringify(intentLink)}; }, 150);
  </script>
</body>
</html>`);
        }

        // Redirect to the original URL or homepage after successful authentication
        return res.redirect(returnTo);
      });
    })(req, res, next);
  });

  // Exchange a deep-link one-time code for a webview session (mobile app).
  app.post('/api/auth/mobile-exchange', sensitiveLimiter, async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const entry = code ? consumeMobileAuthCode(code) : null;
    if (!entry) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }
    const user = await userRepo.getUser(entry.userId);
    if (!user) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }
    req.login(user, (err) => {
      if (err) {
        return res.status(500).json({ message: 'Login failed' });
      }
      const { password: _pw, ...safeUser } = user as any;
      res.json({ ...safeUser, returnTo: entry.returnTo });
    });
  });
}
