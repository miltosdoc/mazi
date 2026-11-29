/**
 * Email Repository
 *
 * What the mailer keeps: each member's email preferences, and the delivery
 * ledger that makes sure one message goes out once.
 *
 * No address is stored here. A recipient's address is read from the account
 * at the moment of sending.
 */

import { db } from '../db';
import { emailNotificationPrefs, userConsents, users } from '../../shared/schema';
import { desc, eq, sql } from 'drizzle-orm';

export type EmailPrefsRow = typeof emailNotificationPrefs.$inferSelect;

export class EmailRepository {
  // ── preferences ────────────────────────────────────────────────────────

  async getPrefs(userId: number): Promise<EmailPrefsRow | undefined> {
    const [row] = await db.select().from(emailNotificationPrefs).where(eq(emailNotificationPrefs.userId, userId));
    return row || undefined;
  }

  /**
   * The member's preferences, created with the defaults on first sight.
   * `unsubscribeId` is used only if the row does not exist yet; of two
   * requests arriving together, both get the row that landed.
   */
  async getOrCreatePrefs(userId: number, unsubscribeId: string): Promise<EmailPrefsRow> {
    const existing = await this.getPrefs(userId);
    if (existing) return existing;
    await db.insert(emailNotificationPrefs).values({ userId, unsubscribeId }).onConflictDoNothing();
    const row = await this.getPrefs(userId);
    if (!row) throw new Error('email preferences could not be created');
    return row;
  }

  async updatePrefs(userId: number, changes: { masterEnabled: boolean; categories: EmailPrefsRow['categories'] }): Promise<void> {
    await db.update(emailNotificationPrefs)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(emailNotificationPrefs.userId, userId));
  }

  /** Switch every optional email off for whoever holds this unsubscribe id. False when nobody does. */
  async disableAllByUnsubscribeId(unsubscribeId: string): Promise<boolean> {
    const updated = await db.update(emailNotificationPrefs)
      .set({ masterEnabled: false, updatedAt: new Date() })
      .where(eq(emailNotificationPrefs.unsubscribeId, unsubscribeId))
      .returning({ userId: emailNotificationPrefs.userId });
    return updated.length > 0;
  }

  // ── the recipient, read at send time ───────────────────────────────────

  /**
   * Address, name and language of one member. The language is their own
   * setting; the locale of the consent text they once accepted is only a
   * fallback for accounts older than that setting.
   */
  async getRecipient(userId: number): Promise<{ email: string | null; name: string | null; locale: string | null } | undefined> {
    const [user] = await db
      .select({ email: users.email, name: users.name, locale: users.locale })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) return undefined;
    if (user.locale) return user;
    const [consent] = await db
      .select({ locale: userConsents.locale })
      .from(userConsents)
      .where(eq(userConsents.userId, userId))
      .orderBy(desc(userConsents.acceptedAt))
      .limit(1);
    return { ...user, locale: consent?.locale ?? null };
  }

  // ── the delivery ledger ────────────────────────────────────────────────

  /**
   * Take the delivery slot for this key. True when this caller now holds it.
   *
   * A row in 'queued' is a lease: if a process died mid-send it would
   * otherwise block the key for ever, so a claim older than fifteen minutes
   * can be taken over and its clock reset. 'sent' and 'suppressed' are final:
   * a retry must not re-decide a suppression and mail someone who opted out.
   */
  async claimDelivery(idempotencyKey: string, userId: number | null, template: string): Promise<boolean> {
    const claimed = await db.execute(sql`
      INSERT INTO email_deliveries (idempotency_key, user_id, template, status)
      VALUES (${idempotencyKey}, ${userId}, ${template}, 'queued')
      ON CONFLICT (idempotency_key) DO UPDATE
        SET status = 'queued', error = NULL, created_at = NOW()
        WHERE email_deliveries.status = 'failed'
           OR (email_deliveries.status = 'queued'
               AND email_deliveries.created_at < NOW() - INTERVAL '15 minutes')
      RETURNING id
    `);
    return claimed.rows.length > 0;
  }

  async finishDelivery(idempotencyKey: string, status: 'sent' | 'failed' | 'suppressed', error?: string): Promise<void> {
    await db.execute(sql`
      UPDATE email_deliveries
      SET status = ${status},
          error = ${error ?? null},
          sent_at = ${status === 'sent' ? sql`NOW()` : sql`NULL`}
      WHERE idempotency_key = ${idempotencyKey}
    `);
  }

  /** Delete ledger rows older than this many days. Returns how many. */
  async deleteDeliveriesOlderThan(days: number): Promise<number> {
    const deleted = await db.execute(sql`
      DELETE FROM email_deliveries
      WHERE created_at < NOW() - make_interval(days => ${days})
      RETURNING id
    `);
    return deleted.rows.length;
  }
}
