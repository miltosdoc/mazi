/**
 * Member Removal Repository
 *
 * Persistence for removing a member: the removal log and its rejoin cooldown,
 * and the removal votes of autonomous communities with their ballots.
 *
 * The rules (who may vote, what outcome a tally means, how long a cooldown
 * lasts) live in shared/member-removal.ts and server/utils/member-removal.ts.
 */

import { db } from '../db';
import {
  communities,
  communityMembers,
  communityJoinRequests,
  communityInvites,
  communitySettingVotes,
  communityRemovals,
  communityRemovalVotes,
  communityRemovalBallots,
  sortitionBodies,
  sortitionMembers,
  type CommunityRemoval,
  type CommunityRemovalVote,
} from '../../shared/schema';
import { and, desc, eq, gt, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { isUniqueViolation } from '../utils/db-errors';

type VoteScope = Pick<CommunityRemovalVote, 'communityId' | 'targetUserId' | 'createdAt'>;

export class MemberRemovalRepository {
  // ── removals and their cooldown ────────────────────────────────────────

  /** The removal that still keeps this user out of the community, if any. */
  async activeRemoval(communityId: number, userId: number): Promise<CommunityRemoval | null> {
    const [row] = await db
      .select()
      .from(communityRemovals)
      .where(and(
        eq(communityRemovals.communityId, communityId),
        eq(communityRemovals.userId, userId),
        isNull(communityRemovals.liftedAt),
        gt(communityRemovals.rejoinAfter, new Date()),
      ))
      .orderBy(desc(communityRemovals.rejoinAfter))
      .limit(1);
    return row ?? null;
  }

  /** Lift a cooldown early. False when it was not this community's or was already lifted. */
  async liftRemoval(communityId: number, removalId: number, byUserId: number): Promise<boolean> {
    const rows = await db
      .update(communityRemovals)
      .set({ liftedAt: new Date(), liftedByUserId: byUserId })
      .where(and(
        eq(communityRemovals.id, removalId),
        eq(communityRemovals.communityId, communityId),
        isNull(communityRemovals.liftedAt),
      ))
      .returning({ id: communityRemovals.id });
    return rows.length > 0;
  }

  /** The removal log of a community, newest first. */
  async listRemovals(communityId: number, limit: number): Promise<CommunityRemoval[]> {
    return db
      .select()
      .from(communityRemovals)
      .where(eq(communityRemovals.communityId, communityId))
      .orderBy(desc(communityRemovals.createdAt))
      .limit(limit);
  }

  /**
   * Remove a member and everything that would let them keep acting as one,
   * in one transaction. Their past contributions — proposals, comments,
   * ballots already cast — stay: ballots are anchored in the vote chain and
   * must not change.
   *
   * Returns the removal and the settings they had voted on, which the caller
   * recounts without them.
   */
  async applyRemoval(params: {
    communityId: number;
    userId: number;
    reason: string;
    /** Admin who removed them; null when a vote did. */
    removedByUserId: number | null;
    voteId?: number | null;
    rejoinAfter: Date;
  }): Promise<{ removal: CommunityRemoval; settingKeys: string[] }> {
    const { communityId, userId } = params;
    const now = new Date();

    return db.transaction(async (tx) => {
      await tx.delete(communityMembers).where(and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
      ));

      // Admin power lives on the community row too (see removeCommunityMember).
      const [community] = await tx
        .select({ adminIds: communities.adminIds })
        .from(communities)
        .where(eq(communities.id, communityId));
      const adminIds = Array.isArray(community?.adminIds) ? community.adminIds as number[] : [];
      if (adminIds.includes(userId)) {
        await tx.update(communities)
          .set({ adminIds: adminIds.filter((id) => id !== userId) })
          .where(eq(communities.id, communityId));
      }

      // Their say over the community's settings goes with their membership.
      const settingVotes = await tx
        .delete(communitySettingVotes)
        .where(and(
          eq(communitySettingVotes.communityId, communityId),
          eq(communitySettingVotes.userId, userId),
        ))
        .returning({ key: communitySettingVotes.settingKey });

      // No way back in through a pending application or an unused invitation.
      await tx.update(communityJoinRequests)
        .set({ status: 'rejected', decidedAt: now, decidedByUserId: params.removedByUserId })
        .where(and(
          eq(communityJoinRequests.communityId, communityId),
          eq(communityJoinRequests.userId, userId),
          eq(communityJoinRequests.status, 'pending'),
        ));
      await tx.update(communityInvites)
        .set({ status: 'revoked' })
        .where(and(
          eq(communityInvites.communityId, communityId),
          eq(communityInvites.invitedUserId, userId),
          eq(communityInvites.status, 'pending'),
        ));

      // A seat they have not filled yet in a running jury would only stall it.
      const bodies = await tx
        .select({ id: sortitionBodies.id })
        .from(sortitionBodies)
        .where(and(
          eq(sortitionBodies.communityId, communityId),
          inArray(sortitionBodies.status, ['selecting', 'active']),
        ));
      if (bodies.length > 0) {
        await tx.delete(sortitionMembers).where(and(
          inArray(sortitionMembers.bodyId, bodies.map((b) => b.id)),
          eq(sortitionMembers.userId, userId),
          eq(sortitionMembers.responded, false),
        ));
      }

      // Open removal votes: a vote about them is moot; their ballots in
      // others no longer count, since they are no longer a member.
      await tx.update(communityRemovalVotes)
        .set({ status: 'cancelled', decidedAt: now })
        .where(and(
          eq(communityRemovalVotes.communityId, communityId),
          eq(communityRemovalVotes.targetUserId, userId),
          eq(communityRemovalVotes.status, 'open'),
          params.voteId ? ne(communityRemovalVotes.id, params.voteId) : sql`true`,
        ));
      const openVotes = await tx
        .select({ id: communityRemovalVotes.id })
        .from(communityRemovalVotes)
        .where(and(
          eq(communityRemovalVotes.communityId, communityId),
          eq(communityRemovalVotes.status, 'open'),
        ));
      if (openVotes.length > 0) {
        await tx.delete(communityRemovalBallots).where(and(
          inArray(communityRemovalBallots.voteId, openVotes.map((v) => v.id)),
          eq(communityRemovalBallots.userId, userId),
        ));
      }

      const [removal] = await tx.insert(communityRemovals).values({
        communityId,
        userId,
        removedByUserId: params.removedByUserId,
        voteId: params.voteId ?? null,
        reason: params.reason,
        rejoinAfter: params.rejoinAfter,
      }).returning();

      return { removal, settingKeys: Array.from(new Set(settingVotes.map((v) => v.key))) };
    });
  }

  // ── removal votes ──────────────────────────────────────────────────────

  async getVote(voteId: number): Promise<CommunityRemovalVote | null> {
    const [vote] = await db.select().from(communityRemovalVotes).where(eq(communityRemovalVotes.id, voteId));
    return vote ?? null;
  }

  /** When a vote to remove this member last failed, if that was after `since`. */
  async lastRejectedSince(communityId: number, targetUserId: number, since: Date): Promise<Date | null> {
    const [row] = await db
      .select({ decidedAt: communityRemovalVotes.decidedAt })
      .from(communityRemovalVotes)
      .where(and(
        eq(communityRemovalVotes.communityId, communityId),
        eq(communityRemovalVotes.targetUserId, targetUserId),
        eq(communityRemovalVotes.status, 'rejected'),
        gt(communityRemovalVotes.decidedAt, since),
      ))
      .orderBy(desc(communityRemovalVotes.decidedAt))
      .limit(1);
    return row?.decidedAt ?? null;
  }

  /**
   * Open a vote with its opener's yes already cast, together. Null when one
   * is already open for this member: a partial unique index allows only one.
   */
  async openVote(values: {
    communityId: number;
    targetUserId: number;
    openedByUserId: number;
    reason: string;
    createdAt: Date;
    closesAt: Date;
  }): Promise<CommunityRemovalVote | null> {
    try {
      return await db.transaction(async (tx) => {
        const [vote] = await tx.insert(communityRemovalVotes).values(values).returning();
        await tx.insert(communityRemovalBallots).values({ voteId: vote.id, userId: values.openedByUserId, choice: 'yes' });
        return vote;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  /** Members who may vote: joined before the vote opened, minus the person it is about. */
  async eligibleVoterIds(vote: VoteScope): Promise<number[]> {
    const rows = await db
      .select({ userId: communityMembers.userId })
      .from(communityMembers)
      .where(and(
        eq(communityMembers.communityId, vote.communityId),
        ne(communityMembers.userId, vote.targetUserId),
        lt(communityMembers.joinedAt, vote.createdAt),
      ));
    return rows.map((r) => r.userId);
  }

  /** Yes and no among the ballots of members who are still eligible. */
  async countBallots(voteId: number, eligible: number[]): Promise<{ yes: number; no: number }> {
    if (eligible.length === 0) return { yes: 0, no: 0 };
    const rows = await db
      .select({ choice: communityRemovalBallots.choice, n: sql<number>`cast(count(*) as int)` })
      .from(communityRemovalBallots)
      .where(and(
        eq(communityRemovalBallots.voteId, voteId),
        inArray(communityRemovalBallots.userId, eligible),
      ))
      .groupBy(communityRemovalBallots.choice);
    return {
      yes: rows.find((r) => r.choice === 'yes')?.n ?? 0,
      no: rows.find((r) => r.choice === 'no')?.n ?? 0,
    };
  }

  /** Cast or change a ballot. */
  async upsertBallot(voteId: number, userId: number, choice: string): Promise<void> {
    await db.insert(communityRemovalBallots)
      .values({ voteId, userId, choice })
      .onConflictDoUpdate({
        target: [communityRemovalBallots.voteId, communityRemovalBallots.userId],
        set: { choice, updatedAt: new Date() },
      });
  }

  /** This member's own choice in each of these votes. Nobody else's is ever read out. */
  async ownChoices(voteIds: number[], userId: number): Promise<Map<number, string>> {
    if (voteIds.length === 0) return new Map();
    const rows = await db
      .select({ voteId: communityRemovalBallots.voteId, choice: communityRemovalBallots.choice })
      .from(communityRemovalBallots)
      .where(and(inArray(communityRemovalBallots.voteId, voteIds), eq(communityRemovalBallots.userId, userId)));
    return new Map(rows.map((r) => [r.voteId, r.choice]));
  }

  async setTargetResponse(voteId: number, text: string | null): Promise<void> {
    await db.update(communityRemovalVotes).set({ targetResponse: text }).where(eq(communityRemovalVotes.id, voteId));
  }

  /** Withdraw a vote, only if it is still open. */
  async cancelVote(voteId: number): Promise<void> {
    await db.update(communityRemovalVotes)
      .set({ status: 'cancelled', decidedAt: new Date() })
      .where(and(eq(communityRemovalVotes.id, voteId), eq(communityRemovalVotes.status, 'open')));
  }

  /**
   * Record the outcome of an open vote. Null when it was no longer open:
   * of several callers settling at once, only one gets the row back and
   * acts on the result.
   */
  async decideVote(
    voteId: number,
    outcome: CommunityRemovalVote['status'],
    tally: { yes: number; no: number; eligible: number },
  ): Promise<CommunityRemovalVote | null> {
    const [decided] = await db.update(communityRemovalVotes)
      .set({ status: outcome, yesCount: tally.yes, noCount: tally.no, eligibleCount: tally.eligible, decidedAt: new Date() })
      .where(and(eq(communityRemovalVotes.id, voteId), eq(communityRemovalVotes.status, 'open')))
      .returning();
    return decided ?? null;
  }

  /** Open votes past their deadline, in one community or everywhere. */
  async overdueVoteIds(communityId?: number): Promise<number[]> {
    const rows = await db
      .select({ id: communityRemovalVotes.id })
      .from(communityRemovalVotes)
      .where(and(
        eq(communityRemovalVotes.status, 'open'),
        lt(communityRemovalVotes.closesAt, new Date()),
        communityId === undefined ? sql`true` : eq(communityRemovalVotes.communityId, communityId),
      ));
    return rows.map((r) => r.id);
  }

  /** Votes still open, plus those decided in the last 30 days, newest first. */
  async listRecentVotes(communityId: number, limit: number): Promise<CommunityRemovalVote[]> {
    return db
      .select()
      .from(communityRemovalVotes)
      .where(and(
        eq(communityRemovalVotes.communityId, communityId),
        sql`(${communityRemovalVotes.status} = 'open' OR ${communityRemovalVotes.decidedAt} > now() - interval '30 days')`,
      ))
      .orderBy(desc(communityRemovalVotes.createdAt))
      .limit(limit);
  }
}
