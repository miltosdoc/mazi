/**
 * Notification Repository
 *
 * Handles user notifications: get notifications, mark as read,
 * and enrich poll data with user context.
 */

import { db } from '../db';
import { pollNotifications, polls, pollOptions, votes, sortitionNotifications, pushSubscriptions, type Poll } from '../../shared/schema';
import { eq, and, desc, sql } from 'drizzle-orm';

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

  /**
   * Get all notifications for a user.
   * @returns Array of notifications with enriched poll data.
   */
  async getUserNotifications(userId: number) {
    const notifications = await db
      .select()
      .from(pollNotifications)
      .where(eq(pollNotifications.userId, userId))
      .orderBy(desc(pollNotifications.createdAt));

    // Enrich each notification with poll data
    const enriched = [];
    for (const notification of notifications) {
      let poll = undefined;
      if (notification.pollId) {
        const [foundPoll] = await db
          .select()
          .from(polls)
          .where(eq(polls.id, notification.pollId));
        if (foundPoll) {
          poll = await this.enrichPoll(foundPoll, userId);
        }
      }
      enriched.push({ ...notification, poll });
    }

    return enriched;
  }

  /**
   * Mark a notification as read.
   * @returns The updated notification.
   * @throws Error if notification not found.
   */
  async markNotificationAsRead(notificationId: number) {
    const [updatedNotification] = await db
      .update(pollNotifications)
      .set({ read: true })
      .where(eq(pollNotifications.id, notificationId))
      .returning();

    if (!updatedNotification) {
      throw new Error("Notification not found");
    }

    return updatedNotification;
  }

  /**
   * Enrich a poll with options and user vote data.
   * @returns Poll with options and user vote information.
   */
  private async enrichPoll(poll: Poll, userId?: number) {
    // Get options
    const options = await db
      .select()
      .from(pollOptions)
      .where(eq(pollOptions.pollId, poll.id))
      .orderBy(pollOptions.order);

    // Get user vote if provided
    let userVote = undefined;
    if (userId) {
      const [vote] = await db
        .select()
        .from(votes)
        .where(and(
          eq(votes.pollId, poll.id),
          eq(votes.userId, userId)
        ));
      userVote = vote;
    }

    return {
      ...poll,
      options,
      userVote,
    };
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
}
