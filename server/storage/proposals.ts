/**
 * Proposal Repository
 *
 * Handles proposal lifecycle: CRUD, state transitions, LLM validation,
 * support/oppose voting, and category management.
 */

import { db, voteDb } from '../db';
import { proposals, proposalSupport, proposalVotes, proposalOptionSuggestions, communities, users, validationResults, blindSigIssuance, proposalAmendments, debateThreads, debateArguments, type Proposal, type InsertProposal, type ProposalSupport, type ProposalVote } from '../../shared/schema';
import { eq, ne, or, and, asc, desc, ilike, isNull, isNotNull, lt, sql, count, inArray, notInArray } from 'drizzle-orm';
import { isProposalState } from '../../shared/proposal-lifecycle';
import { castProposalVoteWithChain, castAnonymousVoteWithChain, type VoteReceipt } from '../voting/vote-chain';

export class ProposalRepository {

  /** Create a new proposal. */
  async createProposal(insertProposal: InsertProposal): Promise<Proposal> {
    const [proposal] = await db
      .insert(proposals)
      .values(insertProposal)
      .returning();
    return proposal;
  }

  /** Get a proposal by ID. */
  async getProposal(id: number): Promise<Proposal | undefined> {
    const [proposal] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, id));
    return proposal;
  }

  /** Get proposals for a community with optional filters. */
  async getProposals(communityId: number, filters?: { status?: string; category?: string }): Promise<Proposal[]> {
    const conditions = [eq(proposals.communityId, communityId)];
    if (filters?.status) {
      conditions.push(eq(proposals.status, filters.status));
    }
    if (filters?.category) {
      conditions.push(eq(proposals.category, filters.category));
    }
    return await db
      .select()
      .from(proposals)
      .where(and(...conditions))
      .orderBy(desc(proposals.createdAt));
  }

  /** Update a proposal. */
  async updateProposal(id: number, updates: Partial<Proposal>): Promise<Proposal> {
    const [proposal] = await db
      .update(proposals)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(proposals.id, id))
      .returning();
    if (!proposal) throw new Error("Proposal not found");
    return proposal;
  }

  /** Delete a proposal. Caller must enforce status/author rules. */
  async deleteProposal(id: number): Promise<void> {
    await db.delete(proposals).where(eq(proposals.id, id));
  }

  /** Transition proposal to a new state. */
  async transitionProposalState(id: number, newState: string): Promise<Proposal> {
    if (!isProposalState(newState)) {
      throw new Error(`Invalid proposal state: ${newState}`);
    }
    const [proposal] = await db
      .update(proposals)
      .set({ status: newState, updatedAt: new Date() })
      .where(eq(proposals.id, id))
      .returning();
    if (!proposal) throw new Error("Proposal not found");
    return proposal;
  }

  /** Get all proposals (globally). */
  async getAllProposals(limit?: number): Promise<Proposal[]> {
    const query = db
      .select()
      .from(proposals)
      .orderBy(desc(proposals.createdAt));
    if (limit) {
      query.limit(limit);
    }
    return await query;
  }

  /** Search proposals by text. */
  async searchProposals(query: string, limit = 10): Promise<Proposal[]> {
    return await db
      .select()
      .from(proposals)
      .where(ilike(proposals.question, `%${query}%`))
      .limit(limit)
      .orderBy(desc(proposals.createdAt));
  }

  /** Get proposal support counts. */
  async getProposalSupport(proposalId: number, userId?: number): Promise<{ support: number; oppose: number; userVote?: string }> {
    const supports = await db
      .select({ count: count() })
      .from(proposalSupport)
      .where(and(
        eq(proposalSupport.proposalId, proposalId),
        eq(proposalSupport.type, 'support')
      ));
    
    const opposes = await db
      .select({ count: count() })
      .from(proposalSupport)
      .where(and(
        eq(proposalSupport.proposalId, proposalId),
        eq(proposalSupport.type, 'oppose')
      ));

    const result: { support: number; oppose: number; userVote?: string } = {
      support: supports[0]?.count || 0,
      oppose: opposes[0]?.count || 0
    };

    if (userId) {
      const [userVote] = await db
        .select()
        .from(proposalSupport)
        .where(and(
          eq(proposalSupport.proposalId, proposalId),
          eq(proposalSupport.userId, userId)
        ));
      if (userVote) {
        result.userVote = userVote.type;
      }
    }

    return result;
  }

  /**
   * Cast a final ratification vote. Append-only: re-voting inserts a new row
   * and supersedes the prior one via the hash-chain helper.
   */
  async castProposalVote(proposalId: number, userId: number, choice: string): Promise<ProposalVote & { receipt: VoteReceipt }> {
    return await castProposalVoteWithChain({ proposalId, userId, choice });
  }

  /** Get the user's current (non-superseded) vote on a proposal. */
  async getUserProposalVote(proposalId: number, userId: number): Promise<ProposalVote | undefined> {
    const [vote] = await db
      .select()
      .from(proposalVotes)
      .where(and(
        eq(proposalVotes.proposalId, proposalId),
        eq(proposalVotes.userId, userId),
        isNull(proposalVotes.supersededById),
      ));
    return vote;
  }

  /** Get proposal vote results. */
  async getProposalVoteResults(proposalId: number): Promise<{
    yes: number;
    no: number;
    abstain: number;
    total: number;
    participants: number;
    participationPct: number;
    passes: boolean;
    meetsQuorum: boolean;
    minParticipationPct: number;
  }> {
    const { communityMembers, communities } = await import('../../shared/schema');

    const proposal = await this.getProposal(proposalId);
    if (!proposal) {
      return {
        yes: 0, no: 0, abstain: 0, total: 0,
        participants: 0, participationPct: 0,
        passes: false, meetsQuorum: false, minParticipationPct: 0,
      };
    }

    const tallies = await db
      .select({ choice: proposalVotes.choice, count: count() })
      .from(proposalVotes)
      .where(and(
        eq(proposalVotes.proposalId, proposalId),
        isNull(proposalVotes.supersededById),
      ))
      .groupBy(proposalVotes.choice);

    const yes = tallies.find(t => t.choice === 'yes')?.count ?? 0;
    const no = tallies.find(t => t.choice === 'no')?.count ?? 0;
    const abstain = tallies.find(t => t.choice === 'abstain')?.count ?? 0;
    const total = yes + no + abstain;

    const [community] = await db
      .select({ minParticipationPct: communities.minParticipationPct })
      .from(communities)
      .where(eq(communities.id, proposal.communityId));
    // Stored as a percentage (0–100); compared and returned as a share.
    const minParticipationPct = Number(community?.minParticipationPct ?? 0) / 100;

    const [memberRow] = await db
      .select({ count: count() })
      .from(communityMembers)
      .where(eq(communityMembers.communityId, proposal.communityId));
    const memberCount = memberRow?.count ?? 0;

    const participants = total;
    const participationPct = memberCount > 0 ? participants / memberCount : 0;
    const meetsQuorum = participationPct >= minParticipationPct;
    const passes = meetsQuorum && (yes + no) > 0 && yes > no;

    return {
      yes, no, abstain, total,
      participants, participationPct,
      passes, meetsQuorum, minParticipationPct,
    };
  }

  /** The newest proposals that are neither drafts nor archived, with community and author names: the feed's proposal cards. */
  async recentPublic(limit: number) {
    return db.select({
      id: proposals.id,
      question: proposals.question,
      solution: proposals.solution,
      status: proposals.status,
      kind: proposals.kind,
      thumbnailKey: proposals.thumbnailKey,
      createdAt: proposals.createdAt,
      communityId: proposals.communityId,
      communityName: communities.name,
      authorName: users.name,
    })
      .from(proposals)
      .innerJoin(communities, eq(proposals.communityId, communities.id))
      .innerJoin(users, eq(proposals.authorId, users.id))
      .where(notInArray(proposals.status, ['draft', 'archived']))
      .orderBy(desc(proposals.createdAt))
      .limit(limit);
  }

  /** Which community each of these proposals belongs to, and its status. */
  async getCommunityLinks(proposalIds: number[]): Promise<Array<{ id: number; communityId: number; status: string }>> {
    if (proposalIds.length === 0) return [];
    return db
      .select({ id: proposals.id, communityId: proposals.communityId, status: proposals.status })
      .from(proposals)
      .where(inArray(proposals.id, proposalIds));
  }

  /** Drafts are private to their author; everything else is shared. */
  private visibleTo(viewerId: number | undefined) {
    return viewerId
      ? or(ne(proposals.status, 'draft'), eq(proposals.authorId, viewerId))
      : ne(proposals.status, 'draft');
  }

  /** The proposals of these communities this viewer may see, newest first: the directory's teasers. */
  async listForCommunities(communityIds: number[], viewerId?: number) {
    if (communityIds.length === 0) return [];
    return db
      .select({
        id: proposals.id,
        communityId: proposals.communityId,
        question: proposals.question,
        status: proposals.status,
        createdAt: proposals.createdAt,
      })
      .from(proposals)
      .where(and(inArray(proposals.communityId, communityIds), this.visibleTo(viewerId)))
      .orderBy(desc(proposals.createdAt));
  }

  /** How many proposals this viewer may see in each of these communities. */
  async countByCommunity(communityIds: number[], viewerId?: number): Promise<Map<number, number>> {
    if (communityIds.length === 0) return new Map();
    const rows = await db
      .select({ communityId: proposals.communityId, count: sql<number>`cast(count(*) as int)` })
      .from(proposals)
      .where(and(inArray(proposals.communityId, communityIds), this.visibleTo(viewerId)))
      .groupBy(proposals.communityId);
    return new Map(rows.map((r) => [r.communityId, r.count]));
  }

  /** Distinct supporters of each of these proposals. Proposals nobody supports are absent. */
  async supporterCounts(proposalIds: number[]): Promise<Map<number, number>> {
    if (proposalIds.length === 0) return new Map();
    const rows = await db
      .select({
        proposalId: proposalSupport.proposalId,
        supporters: sql<number>`cast(count(distinct ${proposalSupport.userId}) as int)`,
      })
      .from(proposalSupport)
      .where(and(eq(proposalSupport.type, 'support'), inArray(proposalSupport.proposalId, proposalIds)))
      .groupBy(proposalSupport.proposalId);
    return new Map(rows.map((r) => [r.proposalId, r.supporters]));
  }

  /** Keep the validator's full verdict for the audit trail. */
  async recordValidation(result: { proposalId: number; score: number; feedback: string; details: unknown; category: string }): Promise<void> {
    await db.insert(validationResults).values({
      proposalId: result.proposalId,
      score: Math.round(result.score),
      feedback: result.feedback,
      details: result.details as any,
      category: result.category,
    });
  }

  /**
   * Record that this member drew their one blind signature for this proposal
   * and sign in the same transaction, so a failed signature leaves no record
   * and the member can ask again. A second request violates the unique index
   * and surfaces as a unique violation.
   *
   * `sign` must not touch the database: it runs while the transaction holds
   * a connection, and waiting for a second one is how the pool ran dry.
   */
  async issueBlindSignature(proposalId: number, userId: number, sign: () => string | Promise<string>): Promise<string> {
    return db.transaction(async (tx) => {
      await tx.insert(blindSigIssuance).values({ proposalId, userId });
      return sign();
    });
  }

  /**
   * Cast an anonymous ballot on the vote connection: a database role that
   * cannot read identity tables when VOTE_DATABASE_URL is set.
   */
  async castAnonymousBallot(proposalId: number, voteToken: string, choice: string) {
    return castAnonymousVoteWithChain({ proposalId, voteToken, choice, database: voteDb });
  }

  /** Whether a ballot with this row hash is in the proposal's chain. Never the choice. */
  async findBallotByRowHash(proposalId: number, rowHash: string): Promise<{ castAt: Date | null } | undefined> {
    const [row] = await db
      .select({ castAt: proposalVotes.castAt })
      .from(proposalVotes)
      .where(and(eq(proposalVotes.proposalId, proposalId), eq(proposalVotes.rowHash, rowHash)))
      .limit(1);
    return row || undefined;
  }

  /** Whether a ballot cast with this token is in the proposal's chain. Never the choice. */
  async findBallotByToken(proposalId: number, voteToken: string): Promise<{ castAt: Date | null; rowHash: string | null } | undefined> {
    const [row] = await db
      .select({ castAt: proposalVotes.castAt, rowHash: proposalVotes.rowHash })
      .from(proposalVotes)
      .where(and(eq(proposalVotes.proposalId, proposalId), eq(proposalVotes.voteToken, voteToken)))
      .limit(1);
    return row || undefined;
  }

  /**
   * How much other people have put into this proposal: amendments, signals,
   * ballots and debate. Zero across the board means it is still only its
   * author's and may be deleted.
   */
  async engagement(proposalId: number): Promise<{ amendments: number; support: number; votes: number; debate: number }> {
    const countIn = async (table: any, column: any) => {
      const [row] = await db.select({ c: count() }).from(table).where(eq(column, proposalId));
      return row?.c ?? 0;
    };
    const [amendments, support, votes, threads, args] = await Promise.all([
      countIn(proposalAmendments, proposalAmendments.proposalId),
      countIn(proposalSupport, proposalSupport.proposalId),
      countIn(proposalVotes, proposalVotes.proposalId),
      countIn(debateThreads, debateThreads.proposalId),
      countIn(debateArguments, debateArguments.proposalId),
    ]);
    return { amendments, support, votes, debate: threads + args };
  }

  /**
   * Whether anyone has begun to vote: a ballot recorded, or an anonymous
   * ballot signed and waiting out its delay.
   */
  async votingHasBegun(proposalId: number): Promise<boolean> {
    const [[votes], [issued]] = await Promise.all([
      db.select({ c: count() }).from(proposalVotes).where(eq(proposalVotes.proposalId, proposalId)),
      db.select({ c: count() }).from(blindSigIssuance).where(eq(blindSigIssuance.proposalId, proposalId)),
    ]);
    return (votes?.c ?? 0) + (issued?.c ?? 0) > 0;
  }

  /**
   * Record a validation verdict and move the proposal out of review, in one
   * transaction. The move is conditional on the proposal still being in
   * review: if another writer routed it meanwhile, nothing is written and
   * the result is null.
   */
  async applyValidation(
    proposalId: number,
    result: { score: number; feedback: string; details: unknown; category: string },
    move: { status: string; phaseDeadline: Date | null; llmValidationRound: number },
  ): Promise<{ validationId: number } | null> {
    return db.transaction(async (tx) => {
      const advanced = await tx
        .update(proposals)
        .set({
          status: move.status,
          phaseDeadline: move.phaseDeadline,
          llmScore: String(result.score),
          llmFeedback: result.feedback,
          llmValidatedAt: new Date(),
          llmValidationRound: move.llmValidationRound,
          updatedAt: new Date(),
        })
        .where(and(eq(proposals.id, proposalId), eq(proposals.status, 'review')))
        .returning({ id: proposals.id });
      if (advanced.length === 0) return null;
      const [persisted] = await tx.insert(validationResults).values({
        proposalId,
        score: Math.round(result.score),
        feedback: result.feedback,
        details: result.details as any,
        category: result.category,
      }).returning({ id: validationResults.id });
      return { validationId: persisted.id };
    });
  }

  /** Decided proposals of a community, oldest decision first: the order its rules were made in. */
  async listDecided(communityId: number): Promise<Proposal[]> {
    return db.select().from(proposals)
      .where(and(eq(proposals.communityId, communityId), eq(proposals.status, 'decided')))
      .orderBy(asc(proposals.updatedAt), asc(proposals.id));
  }

  /** A proposal's community and that community's content visibility, in one read. */
  async getVisibilityScope(proposalId: number): Promise<{ communityId: number; contentVisibility: string | null } | undefined> {
    const [row] = await db
      .select({ communityId: proposals.communityId, contentVisibility: communities.contentVisibility })
      .from(proposals)
      .innerJoin(communities, eq(proposals.communityId, communities.id))
      .where(eq(proposals.id, proposalId));
    return row || undefined;
  }

  // ── options collected for an election or a poll ────────────────────────

  /** The entries on the list, in the order they were added. */
  async listActiveOptions(proposalId: number) {
    return db
      .select({
        id: proposalOptionSuggestions.id,
        label: proposalOptionSuggestions.label,
        userId: proposalOptionSuggestions.userId,
        nomineeUserId: proposalOptionSuggestions.nomineeUserId,
        createdAt: proposalOptionSuggestions.createdAt,
      })
      .from(proposalOptionSuggestions)
      .where(and(eq(proposalOptionSuggestions.proposalId, proposalId), isNull(proposalOptionSuggestions.removedAt)))
      .orderBy(asc(proposalOptionSuggestions.createdAt), asc(proposalOptionSuggestions.id));
  }

  /** Add an entry. A duplicate label or a second candidacy violates a unique index. */
  async addOption(values: { proposalId: number; userId: number; nomineeUserId: number | null; label: string }) {
    const [row] = await db.insert(proposalOptionSuggestions).values(values).returning();
    return row;
  }

  async getActiveOption(proposalId: number, optionId: number) {
    const [row] = await db.select().from(proposalOptionSuggestions)
      .where(and(
        eq(proposalOptionSuggestions.id, optionId),
        eq(proposalOptionSuggestions.proposalId, proposalId),
        isNull(proposalOptionSuggestions.removedAt),
      ));
    return row || undefined;
  }

  /** Take an entry off the list, keeping the record of who removed it. */
  async removeOption(optionId: number, removedBy: number): Promise<void> {
    await db.update(proposalOptionSuggestions)
      .set({ removedAt: new Date(), removedBy })
      .where(eq(proposalOptionSuggestions.id, optionId));
  }

  /** Proposals in a timed phase whose deadline has passed. */
  async listPastDeadline(now: Date): Promise<Proposal[]> {
    return db.select().from(proposals).where(and(
      inArray(proposals.status, ['author_review', 'community_signal', 'final_review', 'voting']),
      isNotNull(proposals.phaseDeadline),
      lt(proposals.phaseDeadline, now),
    ));
  }

  /** Proposals still in review that nothing has touched since `cutoff`. */
  async listStalledInReview(cutoff: Date): Promise<Proposal[]> {
    return db.select().from(proposals).where(and(eq(proposals.status, 'review'), lt(proposals.updatedAt, cutoff)));
  }
}
