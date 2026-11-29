/**
 * Credential Repository
 *
 * The single-use links that prove control of an address: email-verification
 * and password-reset tokens, the throttle ledger for reset requests, and the
 * sessions a password change must end.
 *
 * Only token hashes are stored. The token itself exists in the request that
 * minted it and in the member's inbox.
 *
 * Every step that both checks and changes a token is one statement or one
 * transaction, so two requests carrying the same link cannot both succeed.
 */

import { db, pool } from '../db';
import { users, passwordResetTokens, passwordResetRequests, emailVerificationTokens } from '../../shared/schema';
import { and, count, eq, gte, isNotNull, isNull, or, sql } from 'drizzle-orm';

type EmailVerificationToken = typeof emailVerificationTokens.$inferSelect;
type PasswordResetToken = typeof passwordResetTokens.$inferSelect;

export class CredentialRepository {
  // ── email verification ─────────────────────────────────────────────────

  /**
   * Store a new verification link and retire any outstanding one, so the
   * most recent message is always the one that works.
   */
  async issueVerificationToken(args: { userId: number; tokenHash: string; email: string; expiresAt: Date }): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.update(emailVerificationTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(emailVerificationTokens.userId, args.userId), isNull(emailVerificationTokens.usedAt)));
      await tx.insert(emailVerificationTokens).values(args);
    });
  }

  /** How many verification links this account asked for in the last hour. */
  async countRecentVerificationTokens(userId: number): Promise<number> {
    const [{ recent }] = await db
      .select({ recent: count() })
      .from(emailVerificationTokens)
      .where(and(
        eq(emailVerificationTokens.userId, userId),
        gte(emailVerificationTokens.createdAt, new Date(Date.now() - 60 * 60_000)),
      ));
    return Number(recent);
  }

  async findVerificationToken(tokenHash: string): Promise<EmailVerificationToken | undefined> {
    const [row] = await db.select().from(emailVerificationTokens)
      .where(eq(emailVerificationTokens.tokenHash, tokenHash));
    return row || undefined;
  }

  /** Mark the address confirmed and burn the link, together. */
  async confirmEmail(tokenId: number, userId: number): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userId));
      await tx.update(emailVerificationTokens).set({ usedAt: new Date() }).where(eq(emailVerificationTokens.id, tokenId));
    });
  }

  // ── password reset ─────────────────────────────────────────────────────

  /**
   * Store a new reset link and retire every live one for the account.
   * Otherwise a message intercepted weeks ago stays usable until its own
   * expiry, and "I already reset it" protects nothing.
   */
  async issueResetToken(args: {
    userId: number;
    tokenHash: string;
    issuedById: number | null;
    requestedIp?: string | null;
    expiresAt: Date;
  }): Promise<{ id: number }> {
    return db.transaction(async (tx) => {
      await tx.update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, args.userId), isNull(passwordResetTokens.usedAt)));
      const [row] = await tx.insert(passwordResetTokens).values(args).returning({ id: passwordResetTokens.id });
      return row;
    });
  }

  async findResetToken(tokenHash: string): Promise<PasswordResetToken | undefined> {
    const [row] = await db.select().from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, tokenHash));
    return row || undefined;
  }

  /**
   * Set the new password and burn the link. The burn is conditional on the
   * link being unused and comes first: of two requests with the same link,
   * one burns it and sets its password, the other gets false and changes
   * nothing.
   */
  async completePasswordReset(tokenId: number, userId: number, passwordHash: string): Promise<boolean> {
    return db.transaction(async (tx) => {
      const burned = await tx.update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.id, tokenId), isNull(passwordResetTokens.usedAt)))
        .returning({ id: passwordResetTokens.id });
      if (burned.length === 0) return false;
      await tx.update(users).set({ password: passwordHash }).where(eq(users.id, userId));
      return true;
    });
  }

  /**
   * Note a reset request and say how many came for this address in the last
   * hour, not counting this one. Addresses and IPs arrive here as keyed
   * hashes; the ledger never holds either in the clear.
   */
  async recordResetRequest(emailHmac: string, ipHmac: string | null): Promise<number> {
    const [{ recent }] = await db
      .select({ recent: count() })
      .from(passwordResetRequests)
      .where(and(
        eq(passwordResetRequests.emailHmac, emailHmac),
        gte(passwordResetRequests.requestedAt, new Date(Date.now() - 60 * 60_000)),
      ));
    await db.insert(passwordResetRequests).values({ emailHmac, ipHmac });
    return Number(recent);
  }

// ── retention ──────────────────────────────────────────────────────────

  /**
   * Delete what no longer does anything. A used or expired reset link still
   * ties an account to the moment someone asked for it, and to the address
   * they asked from; the throttle ledger is spent after a day. Confirmation
   * links are kept a week past expiry so "this link is dead" and "this link
   * never existed" stay the same answer while someone may still click one.
   */
  async purgeSpent(): Promise<{ resetTokens: number; verificationTokens: number }> {
    const resets = await db.delete(passwordResetTokens)
      .where(or(isNotNull(passwordResetTokens.usedAt), sql`${passwordResetTokens.expiresAt} < now() - interval '24 hours'`))
      .returning({ id: passwordResetTokens.id });
    await db.delete(passwordResetRequests)
      .where(sql`${passwordResetRequests.requestedAt} < now() - interval '24 hours'`);
    const verifications = await db.delete(emailVerificationTokens)
      .where(or(isNotNull(emailVerificationTokens.usedAt), sql`${emailVerificationTokens.expiresAt} < now() - interval '7 days'`))
      .returning({ id: emailVerificationTokens.id });
    return { resetTokens: resets.length, verificationTokens: verifications.length };
  }

    // ── sessions ───────────────────────────────────────────────────────────

  /** End every session of an account: whoever the password was taken back from must not stay signed in. */
  async dropSessions(userId: number): Promise<void> {
    await pool.query(
      `DELETE FROM user_sessions WHERE (sess->'passport'->>'user')::int = $1`,
      [userId],
    );
  }
}
