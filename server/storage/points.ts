/**
 * Points Repository
 *
 * The Participation Points ledger: awards, each member's cached balance,
 * redemption requests and the treasury ledger.
 *
 * Every entry is an append-only `point_transactions` row; `point_balances`
 * is a cache of their sum and is only ever changed in the same transaction
 * as the row that explains the change. Balances move by relative updates
 * (`balance = balance ± n`) with their condition in the statement, never by
 * writing back a number read earlier, so two requests at once cannot spend
 * the same points or decide the same redemption twice.
 */

import { db } from '../db';
import { pointTransactions, pointBalances, pointRedemptions, treasuryLedger } from '../../shared/schema';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';

export type PointRedemption = typeof pointRedemptions.$inferSelect;

export class PointsRepository {
  // ── awards ─────────────────────────────────────────────────────────────

  /** How many times this member was credited for this action since `since`. */
  async countAwardsSince(userId: number, actionKey: string, since: Date): Promise<number> {
    const [row] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(pointTransactions)
      .where(and(
        eq(pointTransactions.userId, userId),
        eq(pointTransactions.actionKey, actionKey),
        gte(pointTransactions.createdAt, since),
      ));
    return row?.c ?? 0;
  }

  /**
   * Credit one award. False when this (member, action, target) was already
   * credited: a unique index decides, so a hook that fires twice credits once.
   */
  async credit(award: { userId: number; points: number; actionKey: string; refType: string; refId: number; note: string | null }): Promise<boolean> {
    return db.transaction(async (tx) => {
      const inserted = await tx
        .insert(pointTransactions)
        .values({ ...award, kind: 'participation' })
        .onConflictDoNothing({
          target: [pointTransactions.userId, pointTransactions.actionKey, pointTransactions.refType, pointTransactions.refId],
        })
        .returning({ id: pointTransactions.id });
      if (inserted.length === 0) return false;

      await tx
        .insert(pointBalances)
        .values({ userId: award.userId, balance: award.points, lifetimeEarned: award.points })
        .onConflictDoUpdate({
          target: pointBalances.userId,
          set: {
            balance: sql`${pointBalances.balance} + ${award.points}`,
            lifetimeEarned: sql`${pointBalances.lifetimeEarned} + ${award.points}`,
            updatedAt: new Date(),
          },
        });
      return true;
    });
  }

  /** A member's balance and their most recent ledger entries. */
  async getSummary(userId: number, limit: number) {
    const [balanceRow] = await db.select().from(pointBalances).where(eq(pointBalances.userId, userId)).limit(1);
    const transactions = await db.select().from(pointTransactions)
      .where(eq(pointTransactions.userId, userId))
      .orderBy(desc(pointTransactions.id))
      .limit(limit);
    return { balance: balanceRow?.balance ?? 0, lifetimeEarned: balanceRow?.lifetimeEarned ?? 0, transactions };
  }

  // ── redemption ─────────────────────────────────────────────────────────

  /**
   * Open a redemption request and hold its points. Null when the member
   * does not have that many: the balance is reduced by a statement that
   * only applies if enough is there, so two requests cannot both spend it.
   */
  async holdForRedemption(userId: number, points: number, eurAmount: number): Promise<number | null> {
    return db.transaction(async (tx) => {
      const held = await tx.update(pointBalances)
        .set({ balance: sql`${pointBalances.balance} - ${points}`, updatedAt: new Date() })
        .where(and(eq(pointBalances.userId, userId), gte(pointBalances.balance, points)))
        .returning({ userId: pointBalances.userId });
      if (held.length === 0) return null;

      const [redemption] = await tx.insert(pointRedemptions)
        .values({ userId, points, eurAmount: String(eurAmount), targetCurrency: 'EUR', status: 'requested' })
        .returning({ id: pointRedemptions.id });
      // The hold: a negative ledger entry keyed to the redemption row.
      await tx.insert(pointTransactions).values({
        userId,
        kind: 'redemption',
        points: -points,
        actionKey: 'redemption',
        refType: 'redemption',
        refId: redemption.id,
        note: `Redemption request #${redemption.id}`,
      });
      return redemption.id;
    });
  }

  /** Redemptions, newest first: one member's own, or everyone's. */
  async listRedemptions(userId?: number): Promise<PointRedemption[]> {
    const query = db.select().from(pointRedemptions);
    return (userId == null ? query : query.where(eq(pointRedemptions.userId, userId)))
      .orderBy(desc(pointRedemptions.id))
      .limit(200);
  }

  async getRedemption(id: number): Promise<PointRedemption | undefined> {
    const [row] = await db.select().from(pointRedemptions).where(eq(pointRedemptions.id, id)).limit(1);
    return row || undefined;
  }

  /** Approve a request that is still waiting. False if it was already approved or decided. */
  async approveRedemption(id: number): Promise<boolean> {
    const rows = await db.update(pointRedemptions)
      .set({ status: 'approved', decidedAt: new Date() })
      .where(and(eq(pointRedemptions.id, id), eq(pointRedemptions.status, 'requested')))
      .returning({ id: pointRedemptions.id });
    return rows.length > 0;
  }

  /**
   * Reject a redemption and give the held points back. False if it was
   * already paid or rejected: the status changes only from an undecided
   * state, in the same transaction as the refund, so it is refunded once.
   *
   * If the member was erased since, the points have nowhere to go and the
   * request is rejected without a refund.
   */
  async rejectRedemption(id: number): Promise<boolean> {
    return db.transaction(async (tx) => {
      const [r] = await tx.update(pointRedemptions)
        .set({ status: 'rejected', decidedAt: new Date() })
        .where(and(eq(pointRedemptions.id, id), inArray(pointRedemptions.status, ['requested', 'approved'])))
        .returning();
      if (!r) return false;
      if (r.userId == null) return true;
      await tx.insert(pointTransactions).values({
        userId: r.userId,
        kind: 'adjustment',
        points: r.points,
        actionKey: 'redemption_refund',
        refType: 'redemption',
        refId: r.id,
        note: `Refund of rejected redemption #${r.id}`,
      });
      await tx.update(pointBalances)
        .set({ balance: sql`${pointBalances.balance} + ${r.points}`, updatedAt: new Date() })
        .where(eq(pointBalances.userId, r.userId));
      return true;
    });
  }

  /**
   * Mark a redemption paid and write the payout into the treasury ledger,
   * together. False if it was already paid or rejected, so one redemption
   * is never paid out twice.
   */
  async payRedemption(id: number): Promise<boolean> {
    return db.transaction(async (tx) => {
      const [r] = await tx.update(pointRedemptions)
        .set({ status: 'paid', decidedAt: new Date() })
        .where(and(eq(pointRedemptions.id, id), inArray(pointRedemptions.status, ['requested', 'approved'])))
        .returning();
      if (!r) return false;
      await tx.insert(treasuryLedger).values({
        entryType: 'citizen_payout',
        eurAmount: r.eurAmount,
        refType: 'redemption',
        refId: r.id,
        note: `Payout for redemption #${r.id}`,
      });
      return true;
    });
  }

  // ── treasury ───────────────────────────────────────────────────────────

  /** What came in, what was paid out, and how many entries the ledger holds. */
  async treasuryTotals(): Promise<{ inboundEur: number; citizenPayoutsEur: number; entryCount: number }> {
    const [row] = await db
      .select({
        inbound: sql<string>`coalesce(sum(${treasuryLedger.eurAmount}) filter (where ${treasuryLedger.entryType} = 'inbound_payment'), 0)`,
        payouts: sql<string>`coalesce(sum(${treasuryLedger.eurAmount}) filter (where ${treasuryLedger.entryType} = 'citizen_payout'), 0)`,
        entries: sql<number>`count(*)::int`,
      })
      .from(treasuryLedger);
    return { inboundEur: Number(row?.inbound ?? 0), citizenPayoutsEur: Number(row?.payouts ?? 0), entryCount: row?.entries ?? 0 };
  }
}
