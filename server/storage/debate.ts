/**
 * Debate Repository
 *
 * Handles debate threads: create arguments, get arguments for proposals, and support/oppose voting on arguments.
 */

import { db } from '../db';
import { debateArguments, debateThreads, debateVotes, users, type DebateArgument, type DebateThread, type InsertDebateArgument } from '../../shared/schema';
import { eq, and, desc, isNull, sql, type AnyColumn } from 'drizzle-orm';

export class DebateRepository {

async createDebateArgument(insertArgument: InsertDebateArgument): Promise<DebateArgument> {
  const [argument] = await db
    .insert(debateArguments)
    .values(insertArgument)
    .returning();
  return argument;
}

async getDebateArguments(proposalId: number): Promise<DebateArgument[]> {
  return await db
    .select()
    .from(debateArguments)
    .where(eq(debateArguments.proposalId, proposalId));
}

async supportDebateArgument(argumentId: number, userId: number): Promise<DebateArgument> {
  const [argument] = await db
    .update(debateArguments)
    .set({ supportCount: sql`${debateArguments.supportCount} + 1` })
    .where(eq(debateArguments.id, argumentId))
    .returning();
  if (!argument) throw new Error("Debate argument not found");
  return argument;
}

async opposeDebateArgument(argumentId: number, userId: number): Promise<DebateArgument> {
  const [argument] = await db
    .update(debateArguments)
    .set({ oppositionCount: sql`${debateArguments.oppositionCount} + 1` })
    .where(eq(debateArguments.id, argumentId))
    .returning();
  if (!argument) throw new Error("Debate argument not found");
  return argument;
}

/** The proposal an argument or a thread belongs to, or undefined if there is none. */
async getProposalIdOf(kind: 'argument' | 'thread', id: number): Promise<number | undefined> {
  const table = kind === 'argument' ? debateArguments : debateThreads;
  const [row] = await db
    .select({ proposalId: table.proposalId })
    .from(table)
    .where(eq(table.id, id));
  return row?.proposalId;
}

  // ── discussion threads ─────────────────────────────────────────────────

  async getThread(id: number): Promise<DebateThread | undefined> {
    const [thread] = await db.select().from(debateThreads).where(eq(debateThreads.id, id));
    return thread || undefined;
  }

  async createThread(values: { proposalId: number; authorId: number; content: string; parentId: number | null }): Promise<DebateThread> {
    const [thread] = await db.insert(debateThreads).values(values).returning();
    return thread;
  }

  async listThreads(proposalId: number): Promise<DebateThread[]> {
    return db.select().from(debateThreads).where(eq(debateThreads.proposalId, proposalId));
  }

  /**
   * Cast, withdraw or switch a member's vote on a thread, and keep the
   * thread's counters in step with it.
   *
   *   no vote yet        → cast it
   *   same arrow again   → withdraw it
   *   the other arrow    → switch
   *
   * One transaction, with the thread row locked for its length: the vote
   * row and the counters change together, and two clicks arriving at once
   * are applied one after the other instead of both counting as a first vote.
   */
  async toggleThreadVote(threadId: number, userId: number, direction: 'up' | 'down'): Promise<DebateThread | undefined> {
    return db.transaction(async (tx) => {
      const [locked] = await tx.select({ id: debateThreads.id }).from(debateThreads).where(eq(debateThreads.id, threadId)).for('update');
      if (!locked) return undefined;

      const [existing] = await tx.select().from(debateVotes)
        .where(and(eq(debateVotes.threadId, threadId), eq(debateVotes.userId, userId)));

      const plus = (column: AnyColumn) => sql`COALESCE(${column}, 0) + 1`;
      const minus = (column: AnyColumn) => sql`GREATEST(COALESCE(${column}, 0) - 1, 0)`;
      const mine = direction === 'up' ? 'upvotes' : 'downvotes';
      const other = direction === 'up' ? 'downvotes' : 'upvotes';

      let change: Record<string, unknown>;
      if (!existing) {
        await tx.insert(debateVotes).values({ threadId, userId, direction });
        change = { [mine]: plus(debateThreads[mine]) };
      } else if (existing.direction === direction) {
        await tx.delete(debateVotes).where(eq(debateVotes.id, existing.id));
        change = { [mine]: minus(debateThreads[mine]) };
      } else {
        await tx.update(debateVotes).set({ direction }).where(eq(debateVotes.id, existing.id));
        change = { [mine]: plus(debateThreads[mine]), [other]: minus(debateThreads[other]) };
      }
      const [updated] = await tx.update(debateThreads).set(change).where(eq(debateThreads.id, threadId)).returning();
      return updated;
    });
  }

  /** Totals for a proposal's discussion and who wrote most of it. */
  async threadStats(proposalId: number, topContributorLimit: number) {
    const [aggregate] = await db
      .select({
        totalThreads: sql<number>`COUNT(*)::int`,
        totalUpvotes: sql<number>`COALESCE(SUM(${debateThreads.upvotes}), 0)::int`,
        totalDownvotes: sql<number>`COALESCE(SUM(${debateThreads.downvotes}), 0)::int`,
      })
      .from(debateThreads)
      .where(eq(debateThreads.proposalId, proposalId));

    const topContributors = await db
      .select({
        userId: debateThreads.authorId,
        name: users.name,
        threadCount: sql<number>`COUNT(*)::int`,
      })
      .from(debateThreads)
      .innerJoin(users, eq(users.id, debateThreads.authorId))
      .where(eq(debateThreads.proposalId, proposalId))
      .groupBy(debateThreads.authorId, users.name)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(topContributorLimit);

    return {
      totalThreads: aggregate?.totalThreads ?? 0,
      totalUpvotes: aggregate?.totalUpvotes ?? 0,
      totalDownvotes: aggregate?.totalDownvotes ?? 0,
      topContributors,
    };
  }

  /** A proposal's arguments, most supported first: what a summary should lead with. */
  async listArgumentsByStanding(proposalId: number) {
    return db
      .select({
        side: debateArguments.side,
        text: debateArguments.text,
        support: debateArguments.supportCount,
        opposition: debateArguments.oppositionCount,
      })
      .from(debateArguments)
      .where(eq(debateArguments.proposalId, proposalId))
      .orderBy(
        desc(sql`COALESCE(${debateArguments.supportCount}, 0) - COALESCE(${debateArguments.oppositionCount}, 0)`),
        desc(debateArguments.createdAt),
      );
  }

  /** The best-received top-level threads of a proposal's discussion. Replies are left out. */
  async listTopThreads(proposalId: number, limit: number) {
    return db
      .select({ content: debateThreads.content, upvotes: debateThreads.upvotes, downvotes: debateThreads.downvotes })
      .from(debateThreads)
      .where(and(eq(debateThreads.proposalId, proposalId), isNull(debateThreads.parentId)))
      .orderBy(
        desc(sql`COALESCE(${debateThreads.upvotes}, 0) - COALESCE(${debateThreads.downvotes}, 0)`),
        desc(debateThreads.createdAt),
      )
      .limit(limit);
  }
}
