/**
 * Discord Repository
 *
 * A community's connection to a Discord channel, and the record of what has
 * already been posted there so that nothing is announced twice.
 */

import { db } from '../db';
import { communities, communityDiscord, discordPosts, proposals } from '../../shared/schema';
import { and, eq, gt, lt, sql } from 'drizzle-orm';

type ConnectionValues = Omit<typeof communityDiscord.$inferInsert, 'communityId'>;

export class DiscordRepository {
  async getConnection(communityId: number) {
    const [row] = await db.select().from(communityDiscord).where(eq(communityDiscord.communityId, communityId));
    return row ?? null;
  }

  /** The connection together with the community's name and content visibility. */
  async getConnectionWithCommunity(communityId: number) {
    const [row] = await db
      .select({
        webhookUrl: communityDiscord.webhookUrl,
        allowPrivate: communityDiscord.allowPrivate,
        name: communities.name,
        contentVisibility: communities.contentVisibility,
      })
      .from(communityDiscord)
      .innerJoin(communities, eq(communities.id, communityDiscord.communityId))
      .where(eq(communityDiscord.communityId, communityId));
    return row ?? null;
  }

  /** Connect a community, or replace its connection. */
  async saveConnection(communityId: number, values: ConnectionValues): Promise<void> {
    await db.insert(communityDiscord)
      .values({ communityId, ...values })
      .onConflictDoUpdate({ target: communityDiscord.communityId, set: values });
  }

  async deleteConnection(communityId: number): Promise<void> {
    await db.delete(communityDiscord).where(eq(communityDiscord.communityId, communityId));
  }

  async setAllowPrivate(communityId: number, allowPrivate: boolean): Promise<void> {
    await db.update(communityDiscord)
      .set({ allowPrivate, updatedAt: new Date() })
      .where(eq(communityDiscord.communityId, communityId));
  }

  /** Keep the outcome of the last post: null when it went through. */
  async recordResult(communityId: number, error: string | null): Promise<void> {
    await db.update(communityDiscord)
      .set({ lastError: error, updatedAt: new Date() })
      .where(eq(communityDiscord.communityId, communityId));
  }

  /**
   * Claim one announcement. Returns the claim's id, or null when this
   * (community, event, subject) was already claimed: a unique index decides,
   * so two instances cannot both post it.
   */
  async claimPost(communityId: number, event: string, subjectId: number): Promise<number | null> {
    const claimed = await db.insert(discordPosts)
      .values({ communityId, event, subjectId })
      .onConflictDoNothing()
      .returning({ id: discordPosts.id });
    return claimed[0]?.id ?? null;
  }

  /** Give a claim back after a failed post, so a later attempt can retry it. */
  async releasePost(claimId: number): Promise<void> {
    await db.delete(discordPosts).where(eq(discordPosts.id, claimId));
  }

  /**
   * Votes in connected communities that close between one hour and one day
   * from `now` and have not had a "closing soon" post, nor an "opened" post
   * in the last twelve hours.
   */
  async listVotesClosingSoon(now: Date) {
    return db
      .select({ id: proposals.id, communityId: proposals.communityId, question: proposals.question, kind: proposals.kind, phaseDeadline: proposals.phaseDeadline })
      .from(proposals)
      .innerJoin(communityDiscord, eq(communityDiscord.communityId, proposals.communityId))
      .where(and(
        eq(proposals.status, 'voting'),
        gt(proposals.phaseDeadline, new Date(now.getTime() + 60 * 60_000)),
        lt(proposals.phaseDeadline, new Date(now.getTime() + 24 * 60 * 60_000)),
        sql`NOT EXISTS (
          SELECT 1 FROM discord_posts d
          WHERE d.community_id = ${proposals.communityId} AND d.subject_id = ${proposals.id}
            AND (d.event = 'vote_closing' OR (d.event = 'vote_started' AND d.posted_at > now() - interval '12 hours'))
        )`,
      ));
  }
}
