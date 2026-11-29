/**
 * Password Reset Router
 *
 * Getting back into an account: a link the member asks for by email, or one
 * an administrator issues, and the page that spends it.
 */
import type { Express } from "express";
import session from "express-session";
import { credentialRepo, userRepo } from "../storage";
import { passwordPolicySchema } from "@shared/schema";
import { hmacIdentifier, sendSecurityEmailInBackground } from "../utils/email-service";
import { publicUrl } from "../utils/mailer";
import { ADMIN_RESET_TTL_MS, RESET_REQUESTS_PER_EMAIL_PER_HOUR, SELF_RESET_TTL_MINUTES, SELF_RESET_TTL_MS, generateResetToken, hashResetToken, isResetTokenLive } from "../utils/password-reset";
import { reportRouteError } from "../utils/route-error";
import { hashPassword, requireAdmin } from "../auth";
import { sensitiveLimiter, tokenCheckLimiter, resetRequestLimiter } from "../utils/auth-rate-limits";

export function registerPasswordResetRoutes(app: Express): void {
  // ── Password reset ───────────────────────────────────────────────────
  // Two ways to get a link. A member asks for one themselves and it is
  // mailed to them (30 minutes, `issued_by_id` NULL); or an admin mints one
  // and delivers it out of band (24 hours), which is still the only route
  // for someone who has lost access to their address.
  //
  // Both land on the same /reset-password page and burn the same single-use
  // token. Only the SHA-256 is ever stored.


  app.post("/api/admin/accounts/:userId/reset-link", requireAdmin, async (req: any, res) => {
    try {
      const userId = parseInt(req.params.userId, 10);
      if (!Number.isFinite(userId)) {
        return res.status(400).json({ message: "Μη έγκυρο αναγνωριστικό χρήστη" });
      }
      const target = await userRepo.getUser(userId);
      if (!target) return res.status(404).json({ message: "Ο χρήστης δεν βρέθηκε" });

      // One live link per account: minting a new one retires any outstanding
      // link, so a stale message can't be used later to take the account.
      const { token, tokenHash } = generateResetToken();
      const expiresAt = new Date(Date.now() + ADMIN_RESET_TTL_MS);
      await credentialRepo.issueResetToken({
        userId,
        tokenHash,
        issuedById: req.user.id,
        expiresAt,
      });

      await userRepo.createAccountActivity({
        userId,
        deviceFingerprint: null,
        ipAddress: (req.ip as string) || null,
        action: 'password_reset_link_issued',
        userAgent: req.headers['user-agent'] || null,
      });

      const proto = (req.headers['x-forwarded-proto'] as string | undefined) || req.protocol;
      const host = req.get('host');
      // Returned exactly once — only the hash is stored, so this response is
      // the only copy. Losing it means minting another link.
      res.json({
        url: `${proto}://${host}/reset-password?token=${encodeURIComponent(token)}`,
        expiresAt: expiresAt.toISOString(),
        username: target.username,
      });
    } catch (error: any) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Δεν δημιουργήθηκε σύνδεσμος επαναφοράς" });
    }
  });

  /** Look up a live token. Returns null for missing, used, or expired. */
  async function findLiveResetToken(token: string) {
    if (typeof token !== 'string' || !token) return null;
    const row = await credentialRepo.findResetToken(hashResetToken(token));
    return row && isResetTokenLive(row) ? row : null;
  }

  // ── Self-service "I forgot my password" ──────────────────────────────


  /**
   * The same answer, always.
   *
   * Whether the address has an account, whether it is over its own limit,
   * whether the mail server accepted the message — none of it changes what
   * comes back. Anything else turns this endpoint into a way to ask "does
   * this person have a Mazi account?", which for a community platform is
   * a question worth more than the password it protects.
   */
  const RESET_REQUEST_ACK = {
    message: "Αν υπάρχει λογαριασμός με αυτή τη διεύθυνση, θα λάβετε σύντομα email επαναφοράς κωδικού.",
  };

  app.post("/api/password-reset/request", resetRequestLimiter, async (req, res) => {
    // Answer first, work after: the response must not be timed. A caller who
    // can tell "took 40ms" from "took 300ms" learns exactly what the uniform
    // message is there to hide.
    res.json(RESET_REQUEST_ACK);

    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      if (!email || email.length > 320 || !email.includes('@')) return;

      const emailHmac = hmacIdentifier('reset-email', email);
      const ip = (req.ip as string) || null;
      const ipHmac = ip ? hmacIdentifier('reset-ip', ip) : null;

      // Counted before the account lookup, so a nonexistent address is
      // rate-limited exactly like a real one.
      const recent = await credentialRepo.recordResetRequest(emailHmac, ipHmac);

      if (recent >= RESET_REQUESTS_PER_EMAIL_PER_HOUR) return;

      const user = await userRepo.getUserByEmail(email);
      if (!user) return;

      // An account that signed up through Google has no password to reset,
      // and minting a link that sets one would quietly convert it into a
      // password account behind the member's back.
      //
      // But silence here is its own failure: about a third of this platform
      // signs in with Google, and every one of them would get the uniform
      // "check your inbox" and then wait for a link that by design never
      // arrives. The form still cannot say so — that would disclose the
      // account — but an email to the address discloses nothing to anyone
      // except the person who can already read that mailbox.
      if (!user.password) {
        sendSecurityEmailInBackground({
          userId: user.id,
          template: 'google_account',
          // One per hour per account: enough that a second honest attempt
          // gets an answer, not so many that this becomes a way to post
          // mail to someone repeatedly.
          idempotencyKey: `google_account:${user.id}:${Math.floor(Date.now() / 3_600_000)}`,
        });
        return;
      }

      if (user.accountStatus === 'banned') return;

      // Minting retires every outstanding link for the account first.
      const { token, tokenHash } = generateResetToken();
      const expiresAt = new Date(Date.now() + SELF_RESET_TTL_MS);
      const row = await credentialRepo.issueResetToken({
        userId: user.id,
        tokenHash,
        issuedById: null,
        requestedIp: ip,
        expiresAt,
      });

      await userRepo.createAccountActivity({
        userId: user.id,
        deviceFingerprint: null,
        ipAddress: ip,
        action: 'password_reset_requested',
        userAgent: req.headers['user-agent'] || null,
      });

      // The token appears here and nowhere else — not in the jobs table, not
      // in a log line, not in the activity row above.
      sendSecurityEmailInBackground({
        userId: user.id,
        template: 'password_reset',
        idempotencyKey: `password_reset:${row.id}`,
        resetUrl: `${publicUrl()}/reset-password?token=${encodeURIComponent(token)}`,
        expiresInMinutes: SELF_RESET_TTL_MINUTES,
      });
    } catch {
      // The member already has their answer. A failure here must not change
      // it, and must not say anything about which address was involved.
    }
  });

  // Lets the page say "this link is expired" before someone types a new
  // password twice for nothing.
  app.post("/api/password-reset/check", tokenCheckLimiter, async (req, res) => {
    const row = await findLiveResetToken(req.body?.token);
    res.json({ valid: !!row });
  });

  app.post("/api/password-reset", sensitiveLimiter, async (req, res) => {
    try {
      // Same rule as registration — the shared policy, not a copy of it.
      const parsedPassword = passwordPolicySchema.safeParse(req.body?.password);
      if (!parsedPassword.success) {
        const message = parsedPassword.error.issues[0]?.message
          ?? "Ο κωδικός δεν πληροί τις προϋποθέσεις";
        return res.status(400).json({ message, errors: { password: message } });
      }
      const password = parsedPassword.data;
      const row = await findLiveResetToken(req.body?.token);
      if (!row) {
        return res.status(400).json({ message: "Ο σύνδεσμος δεν ισχύει ή έχει λήξει." });
      }

      // The link is burned and the password set together. A second request
      // carrying the same link finds it burned and changes nothing.
      const changed = await credentialRepo.completePasswordReset(row.id, row.userId, await hashPassword(password));
      if (!changed) {
        return res.status(400).json({ message: "Ο σύνδεσμος δεν ισχύει ή έχει λήξει." });
      }

      // Drop every existing session for this account. Whoever the password
      // was being taken back from must not stay signed in on their device.
      try {
        await credentialRepo.dropSessions(row.userId);
      } catch { /* store shape differs — the password change still stands */ }

      await userRepo.createAccountActivity({
        userId: row.userId,
        deviceFingerprint: null,
        ipAddress: (req.ip as string) || null,
        action: 'password_reset_completed',
        userAgent: req.headers['user-agent'] || null,
      });

      // Tell the account holder their password moved. If the reset was not
      // theirs, this is the only thing that will tell them — and it is why
      // it must not be switchable off in notification settings.
      sendSecurityEmailInBackground({
        userId: row.userId,
        template: 'password_changed',
        idempotencyKey: `password_changed:${row.id}`,
        changedAt: new Date(),
      });

      // No session is created here. Someone holding a link that arrived in
      // an inbox they may not own must still prove they can sign in.
      res.json({ ok: true });
    } catch (error: any) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Η επαναφορά απέτυχε. Δοκιμάστε ξανά." });
    }
  });
}
