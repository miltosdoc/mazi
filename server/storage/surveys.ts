/**
 * Survey Repository
 *
 * Database access for the polling module (survey polls, their items and
 * responses). Most of the module's queries still live in
 * server/routers/surveys.ts and server/utils/survey-*.ts and move here as
 * they are untangled.
 */

import { db } from '../db';
import { surveyPolls, type SurveyPoll } from '../../shared/schema';
import { desc, eq, inArray } from 'drizzle-orm';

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
}
