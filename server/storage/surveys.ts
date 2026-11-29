/**
 * Survey Repository
 *
 * Database access for the polling module's HTTP layer: polls, their items,
 * the question bank, stored results, panel enrollment and reward claims.
 *
 * The engine behind it (server/utils/survey-engine.ts, survey-results.ts,
 * survey-module.ts, panel.ts) still runs its own queries.
 *
 * Two connections are in play. Identity-side tables (enrollment, polls) use
 * the main one. Responses live on the vote connection, a database role that
 * cannot read identity tables when VOTE_DATABASE_URL is set.
 */

import { db, voteDb } from '../db';
import {
  surveyPolls, surveyItems, surveyResponses, surveyItemAnswers, surveyResults, panelEnrollments, questionBank,
  moduleItems, panelists, panelProfiles,
  type SurveyPoll, type SurveyResponse,
} from '../../shared/schema';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

type NewSurveyPoll = typeof surveyPolls.$inferInsert;
type NewSurveyItem = typeof surveyItems.$inferInsert;
type SurveyItem = typeof surveyItems.$inferSelect;
type BankQuestion = typeof questionBank.$inferSelect;
type NewBankQuestion = Omit<typeof questionBank.$inferInsert, 'version'>;

export class SurveyRepository {
  async getSurveyPoll(id: number): Promise<SurveyPoll | undefined> {
    const [poll] = await db.select().from(surveyPolls).where(eq(surveyPolls.id, id)).limit(1);
    return poll || undefined;
  }

  /** The newest polls that are live or closed: the feed's poll cards. */
  async recentPublished(limit: number): Promise<SurveyPoll[]> {
    return db.select()
      .from(surveyPolls)
      .where(inArray(surveyPolls.status, ['live', 'closed']))
      .orderBy(desc(surveyPolls.createdAt))
      .limit(limit);
  }

  // ── polls ──────────────────────────────────────────────────────────────

  async createPoll(values: NewSurveyPoll): Promise<SurveyPoll> {
    const [poll] = await db.insert(surveyPolls).values(values).returning();
    return poll;
  }

  async updatePoll(id: number, patch: Partial<NewSurveyPoll>): Promise<SurveyPoll | undefined> {
    const [poll] = await db.update(surveyPolls).set(patch).where(eq(surveyPolls.id, id)).returning();
    return poll || undefined;
  }

  /** The newest polls of any status; the caller decides which the viewer may see. */
  async listRecent(limit: number): Promise<SurveyPoll[]> {
    return db.select().from(surveyPolls).orderBy(desc(surveyPolls.id)).limit(limit);
  }

  /** Which of these polls are closed. */
  async closedAmong(pollIds: number[]): Promise<SurveyPoll[]> {
    if (pollIds.length === 0) return [];
    return db.select().from(surveyPolls)
      .where(and(inArray(surveyPolls.id, pollIds), eq(surveyPolls.status, 'closed')));
  }

  // ── items ──────────────────────────────────────────────────────────────

  /** A poll's items in the order respondents see them. */
  async listItems(pollId: number): Promise<SurveyItem[]> {
    return db.select().from(surveyItems)
      .where(eq(surveyItems.pollId, pollId)).orderBy(asc(surveyItems.position));
  }

  async insertItems(rows: NewSurveyItem[]): Promise<void> {
    if (rows.length === 0) return;
    await db.insert(surveyItems).values(rows);
  }

  /**
   * Apply a creator's edit to a draft in one transaction: reworded items,
   * removed items and the poll's own fields land together or not at all.
   */
  async applyDraftEdit(
    pollId: number,
    edit: {
      updates: Array<{ id: number; text: string; options: string[] | null }>;
      deletions: number[];
      pollPatch: Partial<NewSurveyPoll>;
    },
  ): Promise<SurveyPoll | undefined> {
    return db.transaction(async (tx) => {
      for (const u of edit.updates) {
        await tx.update(surveyItems).set({ text: u.text, options: u.options })
          .where(and(eq(surveyItems.id, u.id), eq(surveyItems.pollId, pollId)));
      }
      if (edit.deletions.length > 0) {
        await tx.delete(surveyItems)
          .where(and(inArray(surveyItems.id, edit.deletions), eq(surveyItems.pollId, pollId)));
      }
      const [poll] = await tx.update(surveyPolls).set(edit.pollPatch).where(eq(surveyPolls.id, pollId)).returning();
      return poll || undefined;
    });
  }

  /** Every item, in any poll, that carries one of these question-bank entries. */
  async itemsForBankQuestions(bankIds: number[]): Promise<SurveyItem[]> {
    if (bankIds.length === 0) return [];
    return db.select().from(surveyItems).where(inArray(surveyItems.questionBankId, bankIds));
  }

  // ── question bank ──────────────────────────────────────────────────────

  /** The whole bank, by code, newest version first. */
  async listQuestionBank(): Promise<BankQuestion[]> {
    return db.select().from(questionBank).orderBy(asc(questionBank.code), desc(questionBank.version));
  }

  /** Every version of one code. */
  async bankVersions(code: string): Promise<BankQuestion[]> {
    return db.select().from(questionBank).where(eq(questionBank.code, code));
  }

  /** The newest active wording of a code: what a new poll carries. */
  async latestActiveBankQuestion(code: string): Promise<BankQuestion | undefined> {
    const [row] = await db.select().from(questionBank)
      .where(and(eq(questionBank.code, code), eq(questionBank.active, true)))
      .orderBy(desc(questionBank.version)).limit(1);
    return row || undefined;
  }

  /** Add a question, or a new version of an existing code. Wording is never edited in place. */
  async addBankVersion(values: NewBankQuestion): Promise<BankQuestion> {
    const [latest] = await db.select({ version: questionBank.version }).from(questionBank)
      .where(eq(questionBank.code, values.code)).orderBy(desc(questionBank.version)).limit(1);
    const [row] = await db.insert(questionBank)
      .values({ ...values, version: latest ? latest.version + 1 : 1 }).returning();
    return row;
  }

  // ── stored results ─────────────────────────────────────────────────────

  /** The published-cohort result stored when a poll closed. */
  async getPublishedResult(pollId: number) {
    const [row] = await db.select().from(surveyResults)
      .where(and(eq(surveyResults.pollId, pollId), eq(surveyResults.cohort, 'published')))
      .limit(1);
    return row || undefined;
  }

  async publishedResultsFor(pollIds: number[]) {
    if (pollIds.length === 0) return [];
    return db.select().from(surveyResults)
      .where(and(inArray(surveyResults.pollId, pollIds), eq(surveyResults.cohort, 'published')));
  }

  // ── panel enrollment (identity side) ───────────────────────────────────

  async isEnrolled(userId: number): Promise<boolean> {
    const [row] = await db.select({ id: panelEnrollments.id }).from(panelEnrollments)
      .where(eq(panelEnrollments.userId, userId)).limit(1);
    return !!row;
  }

  /** Enroll a member once. False when they were already enrolled. */
  async enroll(userId: number, sourceChannel: string): Promise<boolean> {
    const inserted = await db.insert(panelEnrollments)
      .values({ userId, sourceChannel })
      .onConflictDoNothing({ target: [panelEnrollments.userId] })
      .returning({ id: panelEnrollments.id });
    return inserted.length > 0;
  }

  // ── reward claims (vote connection) ────────────────────────────────────

  /**
   * Burn a one-time claim code. True only for the request that burned it:
   * the update is conditional on the code being unused, so two requests with
   * the same code cannot both succeed.
   */
  async burnClaimCode(pollId: number, claimCodeHash: string): Promise<boolean> {
    const burned = await voteDb.update(surveyResponses)
      .set({ claimedAt: new Date() })
      .where(and(
        eq(surveyResponses.pollId, pollId),
        eq(surveyResponses.claimCodeHash, claimCodeHash),
        isNull(surveyResponses.claimedAt),
      ))
      .returning({ id: surveyResponses.id });
    return burned.length > 0;
  }

  // ── opening a poll ─────────────────────────────────────────────────────

  /** Insert items and return their ids in the order given. */
  async insertItemsReturningIds(rows: NewSurveyItem[]): Promise<number[]> {
    if (rows.length === 0) return [];
    const created = await db.insert(surveyItems).values(rows).returning({ id: surveyItems.id });
    return created.map((r) => r.id);
  }

  /**
   * Open a draft for answers: it goes live and receives the platform's
   * module items in the same transaction. Undefined when it was no longer a
   * draft, so opening twice cannot add the module items twice.
   */
  async fieldPoll(pollId: number, moduleRows: NewSurveyItem[], closesAt: Date | null): Promise<SurveyPoll | undefined> {
    return db.transaction(async (tx) => {
      const [poll] = await tx.update(surveyPolls)
        .set({ status: 'live', opensAt: new Date(), closesAt })
        .where(and(eq(surveyPolls.id, pollId), eq(surveyPolls.status, 'draft')))
        .returning();
      if (!poll) return undefined;
      if (moduleRows.length > 0) await tx.insert(surveyItems).values(moduleRows);
      return poll;
    });
  }

  /** The platform's rotating questions for one pool version, in their fixed order. */
  async loadModulePool(poolVersion: number) {
    return db
      .select({ moduleItem: moduleItems, bank: questionBank })
      .from(moduleItems)
      .innerJoin(questionBank, eq(moduleItems.questionBankId, questionBank.id))
      .where(and(eq(moduleItems.poolVersion, poolVersion), eq(moduleItems.active, true)))
      .orderBy(asc(moduleItems.position));
  }

  /** The ids of a poll's module items that carry these bank questions, in order. */
  async moduleItemIdsFor(pollId: number, bankIds: number[]): Promise<number[]> {
    if (bankIds.length === 0) return [];
    const rows = await db
      .select({ id: surveyItems.id })
      .from(surveyItems)
      .where(and(
        eq(surveyItems.pollId, pollId),
        eq(surveyItems.isModuleItem, true),
        inArray(surveyItems.questionBankId, bankIds),
      ))
      .orderBy(asc(surveyItems.position));
    return rows.map((r) => r.id);
  }

  // ── responses (vote connection) ────────────────────────────────────────

  async getResponse(pollId: number, panelistId: number): Promise<SurveyResponse | undefined> {
    const [row] = await voteDb.select().from(surveyResponses)
      .where(and(eq(surveyResponses.pollId, pollId), eq(surveyResponses.panelistId, panelistId)))
      .limit(1);
    return row || undefined;
  }

  /** Start a panelist's response, or return the one they already started. */
  async startResponse(values: typeof surveyResponses.$inferInsert): Promise<SurveyResponse> {
    const [created] = await voteDb.insert(surveyResponses).values(values).onConflictDoNothing().returning();
    if (created) return created;
    const existing = await this.getResponse(values.pollId, values.panelistId);
    if (!existing) throw new Error('survey response could not be started');
    return existing;
  }

  /**
   * Store the answers and mark the response completed, together. False when
   * it was already completed: of two submissions arriving at once, one is
   * recorded and the other changes nothing.
   */
  async completeResponse(
    responseId: number,
    answers: Array<{ itemId: number; value: unknown; timeMs: number | null }>,
    completion: Pick<typeof surveyResponses.$inferInsert, 'completedAt' | 'durationMs' | 'qualityFlags' | 'qualityPassed' | 'claimCodeHash'>,
  ): Promise<boolean> {
    return voteDb.transaction(async (tx) => {
      const marked = await tx.update(surveyResponses)
        .set({ status: 'completed', ...completion })
        .where(and(eq(surveyResponses.id, responseId), ne(surveyResponses.status, 'completed')))
        .returning({ id: surveyResponses.id });
      if (marked.length === 0) return false;
      if (answers.length > 0) {
        await tx.insert(surveyItemAnswers)
          .values(answers.map((a) => ({ responseId, itemId: a.itemId, value: a.value as any, timeMs: a.timeMs })))
          .onConflictDoNothing();
      }
      return true;
    });
  }

  /** How many completed a poll, and how many of those passed the quality gate. */
  async completionStats(pollId: number): Promise<{ completed: number; qualityPassed: number }> {
    const [row] = await voteDb
      .select({
        completed: sql<number>`cast(count(*) as int)`,
        qualityPassed: sql<number>`cast(count(*) filter (where ${surveyResponses.qualityPassed} is true) as int)`,
      })
      .from(surveyResponses)
      .where(and(eq(surveyResponses.pollId, pollId), eq(surveyResponses.status, 'completed')));
    return { completed: row?.completed ?? 0, qualityPassed: row?.qualityPassed ?? 0 };
  }

  /** Everyone who completed a poll, with the channel they were recruited through and their profile. */
  async listCompletedRespondents(pollId: number) {
    return voteDb
      .select({
        responseId: surveyResponses.id,
        panelistId: surveyResponses.panelistId,
        qualityPassed: surveyResponses.qualityPassed,
        sourceChannel: panelists.sourceChannel,
        profile: panelProfiles,
      })
      .from(surveyResponses)
      .innerJoin(panelists, eq(surveyResponses.panelistId, panelists.id))
      .leftJoin(panelProfiles, eq(panelProfiles.panelistId, panelists.id))
      .where(and(eq(surveyResponses.pollId, pollId), eq(surveyResponses.status, 'completed')));
  }

  async listAnswers(responseIds: number[]) {
    if (responseIds.length === 0) return [];
    return voteDb.select().from(surveyItemAnswers).where(inArray(surveyItemAnswers.responseId, responseIds));
  }

  /** Store a poll's computed result for one cohort, replacing an earlier computation. */
  async saveResult(values: typeof surveyResults.$inferInsert): Promise<void> {
    const { pollId: _pollId, cohort: _cohort, ...rest } = values;
    await db.insert(surveyResults).values(values).onConflictDoUpdate({
      target: [surveyResults.pollId, surveyResults.cohort],
      set: { ...rest, computedAt: new Date() },
    });
  }
}
