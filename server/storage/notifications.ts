/**
 * Notification Repository
 *
 * The member's notification inbox and their push subscriptions.
 */

import { db } from '../db';
import { sortitionNotifications, pushSubscriptions, notificationPreferences } from '../../shared/schema';

export type NotificationPreferenceRow = typeof notificationPreferences.$inferSelect;
export type NotificationPreferenceChanges = Partial<Pick<
  typeof notificationPreferences.$inferInsert,
  'sortitionAssigned' | 'sortitionDeadline' | 'sortitionReminder' | 'proposalAdvanced' | 'amendmentReady' | 'voteStarted' | 'reminderHoursBefore'
>>;
import { eq, and, desc, sql, inArray } from 'drizzle-orm';

export interface NotificationListOptions {
  limit: number;
  offset: number;
  unreadOnly: boolean;
}

/** Reject ambiguous inputs and cap a page before it reaches the database. */
export function parseNotificationListQuery(query: Record<string, unknown>): NotificationListOptions {
  const integer = (value: unknown, fallback: number, minimum: number): number => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('Invalid notification pagination');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new Error('Invalid notification pagination');
    return parsed;
  };
  const limit = Math.min(integer(query.limit, 50, 1), 100);
  const offset = integer(query.offset, 0, 0);
  if (offset > 2_147_483_647) throw new Error('Invalid notification offset');
  if (query.unread !== undefined && query.unread !== 'true' && query.unread !== 'false') throw new Error('Invalid notification filter');
  return { limit, offset, unreadOnly: query.unread === 'true' };
}

export class NotificationRepository {

  /** Recipient-scoped notifications with counts independent of the page size. */
  async getSortitionNotifications(userId: number, { limit, offset, unreadOnly }: NotificationListOptions) {
    const unreadConditions = and(eq(sortitionNotifications.userId, userId), eq(sortitionNotifications.read, false));
    const conditions = unreadOnly ? unreadConditions : eq(sortitionNotifications.userId, userId);
    const [notifications, [unread], [total]] = await Promise.all([
      db.select().from(sortitionNotifications).where(conditions)
        .orderBy(desc(sortitionNotifications.createdAt), desc(sortitionNotifications.id)).limit(limit).offset(offset),
      db.select({ count: sql<number>`count(*)::int` }).from(sortitionNotifications).where(unreadConditions),
      db.select({ count: sql<number>`count(*)::int` }).from(sortitionNotifications).where(conditions),
    ]);
    return { notifications, unreadCount: unread?.count ?? 0, total: total?.count ?? 0 };
  }

  // ── Sortition notifications: the member's own inbox ──────────────────────
  // Every method takes the member's id and scopes to it, so a route can never
  // act on someone else's notification by passing an id.

  async countUnreadSortitionNotifications(userId: number): Promise<number> {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(sortitionNotifications)
      .where(and(eq(sortitionNotifications.userId, userId), eq(sortitionNotifications.read, false)));
    return row?.count ?? 0;
  }

  async markSortitionNotificationRead(notificationId: number, userId: number): Promise<'ok' | 'not_found' | 'forbidden'> {
    const [existing] = await db
      .select({ userId: sortitionNotifications.userId })
      .from(sortitionNotifications)
      .where(eq(sortitionNotifications.id, notificationId));
    if (!existing) return 'not_found';
    if (existing.userId !== userId) return 'forbidden';
    await db
      .update(sortitionNotifications)
      .set({ read: true, readAt: new Date() })
      .where(eq(sortitionNotifications.id, notificationId));
    return 'ok';
  }

  async markAllSortitionNotificationsRead(userId: number): Promise<void> {
    await db
      .update(sortitionNotifications)
      .set({ read: true, readAt: new Date() })
      .where(and(eq(sortitionNotifications.userId, userId), eq(sortitionNotifications.read, false)));
  }

  /** Deletes one of the member's notifications; returns how many rows went (0 or 1). */
  async deleteSortitionNotification(notificationId: number, userId: number): Promise<number> {
    const removed = await db
      .delete(sortitionNotifications)
      .where(and(eq(sortitionNotifications.id, notificationId), eq(sortitionNotifications.userId, userId)))
      .returning({ id: sortitionNotifications.id });
    return removed.length;
  }

  /** Clears the member's notifications, or only the ones already read. */
  async clearSortitionNotifications(userId: number, readOnly: boolean): Promise<number> {
    const scope = readOnly
      ? and(eq(sortitionNotifications.userId, userId), eq(sortitionNotifications.read, true))
      : eq(sortitionNotifications.userId, userId);
    const removed = await db
      .delete(sortitionNotifications)
      .where(scope)
      .returning({ id: sortitionNotifications.id });
    return removed.length;
  }

  // ── Web Push subscriptions ───────────────────────────────────────────────

  /** Stores or refreshes a browser's subscription; `created` says which. */
  async upsertPushSubscription(input: { userId: number; endpoint: string; p256dh: string; auth: string; userAgent: string | null }): Promise<{ id: number; created: boolean }> {
    const existing = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, input.endpoint));
    if (existing.length > 0) {
      await db.update(pushSubscriptions)
        .set({ userId: input.userId, p256dh: input.p256dh, auth: input.auth, userAgent: input.userAgent, lastUsedAt: new Date() })
        .where(eq(pushSubscriptions.endpoint, input.endpoint));
      return { id: existing[0].id, created: false };
    }
    const [row] = await db.insert(pushSubscriptions).values(input).returning({ id: pushSubscriptions.id });
    return { id: row.id, created: true };
  }

  async deletePushSubscription(userId: number, endpoint: string): Promise<void> {
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, userId)));
  }

  /** The devices of these members. Only theirs are read, not every subscription on the platform. */
  async pushSubscriptionsOf(userIds: number[]) {
    if (userIds.length === 0) return [];
    return db
      .select({
        id: pushSubscriptions.id,
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
        userId: pushSubscriptions.userId,
      })
      .from(pushSubscriptions)
      .where(inArray(pushSubscriptions.userId, userIds));
  }

  async markPushSubscriptionUsed(id: number): Promise<void> {
    await db.update(pushSubscriptions).set({ lastUsedAt: new Date() }).where(eq(pushSubscriptions.id, id));
  }

  /** Forget a device the push service says is gone. */
  async dropPushSubscription(id: number): Promise<void> {
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, id));
  }

  /**
   * Delete notifications the member has read and that are older than this
   * many days. Unread ones are kept at any age: deleting something nobody
   * has seen would hide it, not tidy it.
   */
  async deleteReadOlderThan(days: number): Promise<number> {
    const rows = await db.delete(sortitionNotifications)
      .where(and(
        eq(sortitionNotifications.read, true),
        sql`${sortitionNotifications.createdAt} < now() - make_interval(days => ${days})`,
      ))
      .returning({ id: sortitionNotifications.id });
    return rows.length;
  }

  // ── which notices a member wants ───────────────────────────────────────

  async getPreferences(userId: number): Promise<NotificationPreferenceRow | undefined> {
    const [row] = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
    return row || undefined;
  }

  /** The member's preferences, created with the defaults on first read. */
  async getOrCreatePreferences(userId: number): Promise<NotificationPreferenceRow> {
    await db.insert(notificationPreferences).values({ userId }).onConflictDoNothing({ target: [notificationPreferences.userId] });
    const row = await this.getPreferences(userId);
    if (!row) throw new Error('notification preferences could not be created');
    return row;
  }

  /**
   * Change some preferences. Values are bound parameters of typed columns;
   * nothing a caller sends is ever part of the statement's text.
   */
  async updatePreferences(userId: number, changes: NotificationPreferenceChanges): Promise<void> {
    if (Object.keys(changes).length === 0) return;
    await db.insert(notificationPreferences)
      .values({ userId, ...changes })
      .onConflictDoUpdate({ target: [notificationPreferences.userId], set: { ...changes, updatedAt: new Date() } });
  }

  // ── writing notices ────────────────────────────────────────────────────

  /** Store notices, many at a time: a notice to a whole community is one statement per 500 members. */
  async insertMany(rows: Array<typeof sortitionNotifications.$inferInsert>): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      await db.insert(sortitionNotifications).values(rows.slice(i, i + 500));
    }
  }

  /** The stored preferences of these members; a member with no row has the defaults. */
  async preferencesOf(userIds: number[]): Promise<Map<number, NotificationPreferenceRow>> {
    if (userIds.length === 0) return new Map();
    const rows = await db.select().from(notificationPreferences).where(inArray(notificationPreferences.userId, userIds));
    return new Map(rows.map((r) => [r.userId, r]));
  }

  /**
   * For members who already got this kind of notice about this proposal in
   * the last 24 hours: bring that notice up to date and mark it unread
   * again, instead of stacking another one. Returns who was updated.
   */
  async rollForwardRecent(args: { userIds: number[]; type: string; proposalId: number; title: string; message: string }): Promise<number[]> {
    if (args.userIds.length === 0) return [];
    const rows = await db.update(sortitionNotifications)
      .set({ title: args.title, message: args.message, read: false, readAt: null, createdAt: sql`now()` })
      .where(and(
        inArray(sortitionNotifications.userId, args.userIds),
        eq(sortitionNotifications.type, args.type),
        eq(sortitionNotifications.proposalId, args.proposalId),
        sql`${sortitionNotifications.createdAt} > now() - interval '24 hours'`,
      ))
      .returning({ userId: sortitionNotifications.userId });
    return Array.from(new Set(rows.map((r) => r.userId)));
  }

  /** Whether this member got this kind of notice about this subject in the last 24 hours. */
  async hasRecent(userId: number, type: string, subject: { proposalId?: number; sortitionBodyId?: number }): Promise<boolean> {
    const scope = subject.proposalId != null
      ? eq(sortitionNotifications.proposalId, subject.proposalId)
      : eq(sortitionNotifications.sortitionBodyId, subject.sortitionBodyId as number);
    const [row] = await db.select({ id: sortitionNotifications.id }).from(sortitionNotifications)
      .where(and(
        eq(sortitionNotifications.userId, userId),
        eq(sortitionNotifications.type, type),
        scope,
        sql`${sortitionNotifications.createdAt} > now() - interval '24 hours'`,
      ))
      .limit(1);
    return !!row;
  }
}
