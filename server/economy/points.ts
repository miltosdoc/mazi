/**
 * Participation Points — the award engine.
 *
 * `awardPoints` is the single entry point for crediting civic participation.
 * It is:
 *  - idempotent — one award per (user, action, target), enforced by a unique
 *    index, so a hook firing twice (retry, replay) credits once;
 *  - cap-aware — honours the rolling-window caps in the schedule;
 *  - non-throwing — a points failure must never break the civic action that
 *    triggered it, so callers can `await awardPoints(...)` safely inline.
 *
 * Every award is one append-only `point_transactions` row plus a cached
 * `point_balances` update, written together in a transaction.
 */

import { pointsRepo } from '../storage';
import type { pointTransactions } from '@shared/schema';
import { POINT_SCHEDULE } from './schedule';

export interface AwardArgs {
  userId: number;
  /** Must be a key in POINT_SCHEDULE. */
  actionKey: string;
  /** What the award is for, e.g. 'proposal' / 'sortition_member'. */
  refType: string;
  /** The id of that thing — the idempotency anchor. */
  refId: number;
  note?: string;
}

export interface AwardResult {
  awarded: boolean;
  points: number;
  reason: 'awarded' | 'already_awarded' | 'capped' | 'unknown_action' | 'error';
}

/** Award participation points for one civic action. Idempotent, never throws. */
export async function awardPoints(args: AwardArgs): Promise<AwardResult> {
  try {
    const rule = POINT_SCHEDULE[args.actionKey];
    if (!rule) return { awarded: false, points: 0, reason: 'unknown_action' };

    // Rolling-window cap (best-effort; idempotency handles exact double-claims).
    if (rule.cap) {
      const since = new Date(Date.now() - rule.cap.windowDays * 86_400_000);
      if (await pointsRepo.countAwardsSince(args.userId, args.actionKey, since) >= rule.cap.max) {
        return { awarded: false, points: 0, reason: 'capped' };
      }
    }

    const credited = await pointsRepo.credit({
      userId: args.userId,
      points: rule.points,
      actionKey: args.actionKey,
      refType: args.refType,
      refId: args.refId,
      note: args.note ?? null,
    });

    return credited
      ? { awarded: true, points: rule.points, reason: 'awarded' }
      : { awarded: false, points: 0, reason: 'already_awarded' };
  } catch (err) {
    console.error('awardPoints failed:', err);
    return { awarded: false, points: 0, reason: 'error' };
  }
}

export interface PointSummary {
  balance: number;
  lifetimeEarned: number;
  transactions: (typeof pointTransactions.$inferSelect)[];
}

/** Balance + recent ledger for one user — for the citizen-facing API. */
export async function getPointSummary(
  userId: number,
  limit = 50,
): Promise<PointSummary> {
  return pointsRepo.getSummary(userId, limit);
}
