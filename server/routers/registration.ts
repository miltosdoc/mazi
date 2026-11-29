/**
 * Registration Router
 *
 * Creating an account, and proving that the address on it is read by its
 * owner. Registered from server/auth.ts once sessions are set up.
 */
import type { Express } from "express";
import session from "express-session";
import { communityRepo, credentialRepo, userRepo } from "../storage";
import { registerUserSchema } from "@shared/schema";
import { User } from "@shared/schema";
import { isUniqueViolation, violatedConstraint } from "../utils/db-errors";
import { CURRENT_CONSENT_VERSION, validateConsent } from "../../shared/consent";
import { consentTextHash } from "../utils/consent-hash";
import { sendSecurityEmail } from "../utils/email-service";
import { publicUrl } from "../utils/mailer";
import { VERIFICATION_RESENDS_PER_HOUR, VERIFICATION_TTL_HOURS, VERIFICATION_TTL_MS, generateVerificationToken, hashVerificationToken, isVerificationTokenLive } from "../utils/email-verification";
import { reportRouteError } from "../utils/route-error";
import { hashPassword, requireAuth, sanitizeUser } from "../auth";
import { sensitiveLimiter, tokenCheckLimiter } from "../utils/auth-rate-limits";

export function registerRegistrationRoutes(app: Express): void {
  app.post("/api/register", sensitiveLimiter, async (req, res, next) => {
    try {
      // GDPR Art. 9(2)(a) — registration requires explicit consent to the
      // current canonical privacy text. Reject before any DB work so a
      // missing/stale consent block never leaves us with a registered
      // member who hasn't agreed.
      const consent = validateConsent(req.body.consent);
      if (!consent) {
        return res.status(400).json({
          message: "Consent required",
          required: { version: CURRENT_CONSENT_VERSION, locales: ['el', 'en'] },
        });
      }

      // Store any returnTo info
      const returnTo = req.body.returnTo || '/feed';

      // Extract client IP
      const clientIp = (req.ip || req.headers['x-forwarded-for'] || (req.connection as any).remoteAddress) as string;
      const deviceFingerprint = req.body.deviceFingerprint;

      // Check for duplicate accounts if we have fingerprint and IP
      if (deviceFingerprint && clientIp) {
        const duplicateCount = await userRepo.checkDuplicateAccounts(deviceFingerprint, clientIp);
        if (duplicateCount >= 3) {
          return res.status(400).send("Έχετε φτάσει το όριο λογαριασμών από αυτήν τη συσκευή");
        }
      }

      // Shape and length checks. Until now nothing validated the body on this
      // side at all — the client's zod resolver was the only gate, which a
      // direct POST simply skips.
      const parsed = registerUserSchema.safeParse(req.body);
      if (!parsed.success) {
        const errors: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const field = issue.path[0];
          if (typeof field === 'string' && !errors[field]) errors[field] = issue.message;
        }
        return res.status(400).json({ message: "Ελέγξτε τα στοιχεία σας", errors });
      }

      // Duplicate checks, reported separately. "Invalid registration data" for
      // both was unactionable: a real person had no idea what to change, and
      // no way to find out.
      //
      // Usernames are public on the platform, so saying one is taken discloses
      // nothing new. The email branch deliberately does NOT confirm that an
      // account exists — it tells the owner what to do without answering the
      // question for a stranger probing addresses.
      const existingUsername = await userRepo.getUserByUsername(parsed.data.username);
      const usernameTaken = {
        message: "Το όνομα χρήστη χρησιμοποιείται ήδη",
        errors: { username: "Αυτό το όνομα χρήστη χρησιμοποιείται ήδη. Δοκιμάστε άλλο." },
      };
      if (existingUsername) return res.status(400).json(usernameTaken);
      const existingEmail = await userRepo.getUserByEmail(parsed.data.email);
      const emailUnusable = {
        message: "Δεν ολοκληρώθηκε η εγγραφή",
        errors: {
          email: "Δεν μπορούμε να χρησιμοποιήσουμε αυτή τη διεύθυνση. "
            + "Αν έχετε ήδη λογαριασμό, δοκιμάστε σύνδεση· διαφορετικά χρησιμοποιήστε άλλη διεύθυνση.",
        },
      };
      if (existingEmail) return res.status(400).json(emailUnusable);

      // Explicit whitelist. Spreading the request body let a caller set ANY
      // users column that this handler didn't happen to override — verified:
      // a plain POST with isAdmin:true produced an administrator
      // account, and isAdmin sits on the same path. Never spread req.body
      // into an insert.
      // The account, its consent and its first activity line are written
      // together: an account with no consent row is the exact state the
      // consent gate exists to prevent.
      let user: User;
      try {
        user = await userRepo.registerUser({
          username: parsed.data.username,
          email: parsed.data.email,
          name: parsed.data.name,
          password: await hashPassword(parsed.data.password),
          deviceFingerprint: deviceFingerprint || null,
          registrationIp: clientIp || null,
          lastLoginIp: clientIp || null,
          accountStatus: 'active',
          // The language they were reading the site in when they signed up.
          // Falls back to the consent locale, then to the platform default.
          locale: parsed.data.locale ?? consent.locale ?? 'el',
          // Member came through the consent gate at registration — clear the
          // default-true flag set by the column default.
          requiresConsent: false,
        } as any, {
          consentVersion: consent.version,
          consentTextHash: consentTextHash(consent.locale),
          locale: consent.locale,
        }, {
          deviceFingerprint: deviceFingerprint || null,
          ipAddress: clientIp || null,
          action: 'registration',
          userAgent: req.headers['user-agent'] || null,
        });
      } catch (error) {
        // Two sign-ups for the same handle or address at the same moment both
        // pass the checks above; the database refuses the second. Answer it
        // the way the check would have.
        if (!isUniqueViolation(error)) throw error;
        return res.status(400).json(/username/.test(violatedConstraint(error) ?? '') ? usernameTaken : emailUnusable);
      }

      // Auto-enrol new users in the General community so they have at least
      // one place to deliberate from day one. Best-effort: a missing General
      // community (e.g. fresh install before seed) must not block signup.
      try {
        const general = await communityRepo.getGeneralCommunity();
        if (general) {
          await communityRepo.ensureMember(general.id, user.id);
        } else {
          console.warn(`[enrol] no General community exists — user ${user.id} registered with no community`);
        }
      } catch (enrolErr: any) {
        console.error(`[enrol] General-community enrolment failed for user ${user.id}: ${enrolErr?.message}`);
      }

      // Prove the address. Best-effort and off the critical path: a mail
      // server that is down or unconfigured must not turn a completed
      // registration into a failed one. The member can ask for another link
      // from their account at any time.
      void issueVerificationEmail(user.id).catch(() => { /* resend exists */ });

      req.login(user, (err) => {
        if (err) return next(err);

        // Also store in session for redundancy
        req.session.returnTo = returnTo;

        // Include returnTo in the response without leaking sensitive user fields.
        res.status(201).json({
          ...sanitizeUser(user),
          returnTo
        });
      });
    } catch (error) {
      next(error);
    }
  });

  // ── Email verification ───────────────────────────────────────────────
  // Proof that the address on an account is real and read by its owner.
  //
  // Nothing is gated on it. Every account that predates this feature is
  // unverified, and refusing them the platform until they click a link would
  // be a self-inflicted outage; the admin page shows who has confirmed and
  // who has not, and gating stays a separate decision.

  /**
   * Mint a link and mail it. Retires any outstanding link first, so the most
   * recent message is always the one that works — the same rule as reset.
   *
   * Returns false when there is nothing to do (no account, already verified),
   * which the resend endpoint uses without telling the caller which it was.
   */
  async function issueVerificationEmail(userId: number): Promise<boolean> {
    const user = await userRepo.getUser(userId);
    if (!user?.email) return false;
    if (user.emailVerifiedAt) return false;

    const { token, tokenHash } = generateVerificationToken();
    await credentialRepo.issueVerificationToken({
      userId,
      tokenHash,
      email: user.email,
      expiresAt: new Date(Date.now() + VERIFICATION_TTL_MS),
    });

    // The token exists here and in the member's inbox. Nowhere else.
    await sendSecurityEmail({
      userId,
      template: 'email_verification',
      idempotencyKey: `email_verification:${tokenHash.slice(0, 32)}`,
      verifyUrl: `${publicUrl()}/verify-email?token=${encodeURIComponent(token)}`,
      expiresInHours: VERIFICATION_TTL_HOURS,
    });
    return true;
  }

  /**
   * Confirm an address.
   *
   * Unauthenticated on purpose: the link is opened from an inbox, often in a
   * different browser from the one that registered, and demanding a session
   * first would strand exactly the people whose address needs confirming.
   * The token is the proof; it grants nothing except setting this one flag.
   */
  app.post("/api/email-verification/verify", tokenCheckLimiter, async (req, res) => {
    try {
      const token = typeof req.body?.token === 'string' ? req.body.token : '';
      if (!token) return res.json({ ok: false });

      const row = await credentialRepo.findVerificationToken(hashVerificationToken(token));

      if (!row) return res.json({ ok: false });

      const user = await userRepo.getUser(row.userId);

      // Already confirmed, by this link or another one. Report success:
      // the member's question is "is my address confirmed", and the answer
      // is yes. A failure here would send them chasing a fixed problem.
      if (user?.emailVerifiedAt) return res.json({ ok: true, alreadyVerified: true });

      if (!isVerificationTokenLive(row, user?.email)) return res.json({ ok: false });

      await credentialRepo.confirmEmail(row.id, row.userId);

      await userRepo.createAccountActivity({
        userId: row.userId,
        deviceFingerprint: null,
        ipAddress: (req.ip as string) || null,
        action: 'email_verified',
        userAgent: req.headers['user-agent'] || null,
      });

      res.json({ ok: true });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ ok: false });
    }
  });

  /** Ask for another link. Signed in, so there is no address to disclose. */
  app.post("/api/email-verification/resend", requireAuth, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const recent = await credentialRepo.countRecentVerificationTokens(userId);

      if (recent >= VERIFICATION_RESENDS_PER_HOUR) {
        return res.status(429).json({
          message: "Ζητήσατε πολλούς συνδέσμους. Δοκιμάστε ξανά σε λίγο.",
        });
      }

      await issueVerificationEmail(userId);
      // Same answer whether a link went out or the address was already
      // confirmed — neither is an error the member needs to act on.
      res.json({ ok: true });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Δεν στάλθηκε ο σύνδεσμος. Δοκιμάστε ξανά." });
    }
  });
}
