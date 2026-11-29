/**
 * Amendments Repository
 *
 * Handles amendment workflow: create, read, update amendments on proposals, and count amendments per proposal.
 */

import { db } from '../db';
import { proposalAmendments, proposals, amendmentComments, amendmentRejectionVotes, users, type ProposalAmendment, type InsertProposalAmendment } from '../../shared/schema';
import { eq, and, asc, desc, sql, count, isNull, inArray } from 'drizzle-orm';

export class AmendmentRepository {

async createAmendment(insertAmendment: InsertProposalAmendment): Promise<ProposalAmendment> {
  const [amendment] = await db
    .insert(proposalAmendments)
    .values(insertAmendment)
    .returning();
  return amendment;
}

async getAmendment(id: number): Promise<ProposalAmendment | undefined> {
  const [amendment] = await db.select().from(proposalAmendments).where(eq(proposalAmendments.id, id));
  return amendment;
}

async getAmendments(proposalId: number): Promise<ProposalAmendment[]> {
  return await db
    .select()
    .from(proposalAmendments)
    .where(eq(proposalAmendments.proposalId, proposalId));
}

async updateAmendment(id: number, updates: Partial<ProposalAmendment>): Promise<ProposalAmendment> {
  const [amendment] = await db
    .update(proposalAmendments)
    .set(updates)
    .where(eq(proposalAmendments.id, id))
    .returning();
  if (!amendment) throw new Error("Amendment not found");
  return amendment;
}

async countAmendmentsForProposal(proposalId: number): Promise<number> {
  const result = await db
    .select({ count: sql<number>`count(*)` })
    .from(proposalAmendments)
    .where(eq(proposalAmendments.proposalId, proposalId));
  return result[0]?.count ?? 0;
}

  /** Amendments the author has not yet accepted or rejected. */
  async countUndecided(proposalId: number): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(proposalAmendments)
      .where(and(eq(proposalAmendments.proposalId, proposalId), isNull(proposalAmendments.authorDecision)));
    return row?.n ?? 0;
  }

  /** How this member voted on rejecting each of these amendments. */
  async rejectionVotesOf(userId: number, amendmentIds: number[]): Promise<Map<number, number>> {
    if (amendmentIds.length === 0) return new Map();
    const rows = await db
      .select({ amendmentId: amendmentRejectionVotes.amendmentId, vote: amendmentRejectionVotes.vote })
      .from(amendmentRejectionVotes)
      .where(and(eq(amendmentRejectionVotes.userId, userId), inArray(amendmentRejectionVotes.amendmentId, amendmentIds)));
    return new Map(rows.map((r) => [r.amendmentId, r.vote]));
  }

  /** Every comment on every amendment of one proposal, oldest first, with the author's name. */
  async listCommentsForProposal(proposalId: number) {
    return db
      .select({
        id: amendmentComments.id,
        amendmentId: amendmentComments.amendmentId,
        authorId: amendmentComments.authorId,
        authorName: users.name,
        content: amendmentComments.content,
        createdAt: amendmentComments.createdAt,
      })
      .from(amendmentComments)
      .innerJoin(proposalAmendments, eq(proposalAmendments.id, amendmentComments.amendmentId))
      .innerJoin(users, eq(users.id, amendmentComments.authorId))
      .where(eq(proposalAmendments.proposalId, proposalId))
      .orderBy(asc(amendmentComments.createdAt));
  }

  async addComment(amendmentId: number, authorId: number, content: string) {
    const [created] = await db
      .insert(amendmentComments)
      .values({ amendmentId, authorId, content })
      .returning();
    return created;
  }

  async getAmendmentsByIds(ids: number[]): Promise<ProposalAmendment[]> {
    if (ids.length === 0) return [];
    return db.select().from(proposalAmendments).where(inArray(proposalAmendments.id, ids));
  }

  /** How many amendments a proposal received in the last `hours`. */
  async countRecent(proposalId: number, hours: number): Promise<number> {
    const [row] = await db.select({ n: count() }).from(proposalAmendments)
      .where(and(eq(proposalAmendments.proposalId, proposalId), sql`${proposalAmendments.createdAt} > now() - make_interval(hours => ${hours})`));
    return row?.n ?? 0;
  }

  /**
   * Proposals in co-drafting whose deadline falls within the next `hours`
   * and whose author has left top-level amendments unjudged.
   */
  async listAuthorsWithUnjudgedNearDeadline(hours: number) {
    return db
      .select({
        proposalId: proposals.id,
        authorId: proposals.authorId,
        communityId: proposals.communityId,
        pending: count(proposalAmendments.id),
      })
      .from(proposals)
      .innerJoin(proposalAmendments, and(
        eq(proposalAmendments.proposalId, proposals.id),
        isNull(proposalAmendments.parentAmendmentId),
        isNull(proposalAmendments.authorDecision),
      ))
      .where(and(
        eq(proposals.status, 'community_signal'),
        sql`${proposals.phaseDeadline} IS NOT NULL`,
        sql`${proposals.phaseDeadline} > now()`,
        sql`${proposals.phaseDeadline} < now() + make_interval(hours => ${hours})`,
      ))
      .groupBy(proposals.id);
  }

  /** A proposal's amendments as a summary wants them: accepted first, then by how the community received them. */
  async listByStanding(proposalId: number, limit: number) {
    return db
      .select({
        text: proposalAmendments.text,
        authorDecision: proposalAmendments.authorDecision,
        status: proposalAmendments.status,
        rejectionUpvotes: proposalAmendments.rejectionUpvotes,
        rejectionDownvotes: proposalAmendments.rejectionDownvotes,
      })
      .from(proposalAmendments)
      .where(eq(proposalAmendments.proposalId, proposalId))
      .orderBy(
        sql`CASE WHEN ${proposalAmendments.authorDecision} = 'accepted' THEN 0 ELSE 1 END`,
        desc(sql`COALESCE(${proposalAmendments.rejectionUpvotes}, 0) - COALESCE(${proposalAmendments.rejectionDownvotes}, 0)`),
        desc(proposalAmendments.createdAt),
      )
      .limit(limit);
  }

  // ── the community's signal on amendments the author rejected ───────────

  /**
   * Record a member's vote on an amendment and bring the amendment's totals
   * up to date, in one transaction. A member has one vote per amendment (a
   * unique index); voting again replaces it.
   */
  async castRejectionVote(amendmentId: number, userId: number, vote: 1 | -1): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.insert(amendmentRejectionVotes)
        .values({ amendmentId, userId, vote })
        .onConflictDoUpdate({ target: [amendmentRejectionVotes.amendmentId, amendmentRejectionVotes.userId], set: { vote } });
      const [totals] = await tx
        .select({
          up: sql<number>`cast(count(*) filter (where ${amendmentRejectionVotes.vote} = 1) as int)`,
          down: sql<number>`cast(count(*) filter (where ${amendmentRejectionVotes.vote} <> 1) as int)`,
        })
        .from(amendmentRejectionVotes)
        .where(eq(amendmentRejectionVotes.amendmentId, amendmentId));
      await tx.update(proposalAmendments)
        .set({ rejectionUpvotes: totals?.up ?? 0, rejectionDownvotes: totals?.down ?? 0 })
        .where(eq(proposalAmendments.id, amendmentId));
    });
  }

  /** The amendments of a proposal that its author rejected. */
  async listRejected(proposalId: number): Promise<ProposalAmendment[]> {
    return db.select().from(proposalAmendments)
      .where(and(eq(proposalAmendments.proposalId, proposalId), eq(proposalAmendments.authorDecision, 'rejected')));
  }

  /** These amendments, only if they belong to this proposal. */
  async listForProposalByIds(proposalId: number, ids: number[]): Promise<ProposalAmendment[]> {
    if (ids.length === 0) return [];
    return db.select().from(proposalAmendments)
      .where(and(eq(proposalAmendments.proposalId, proposalId), inArray(proposalAmendments.id, ids)));
  }
}
