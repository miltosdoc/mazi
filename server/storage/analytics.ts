/**
 * Analytics Repository
 *
 * Platform-wide aggregates over the real data model (communities, proposals,
 * ratification votes, amendments, debate, surveys, conferences). Aggregate
 * counts only — nothing member-identifying — so the endpoints that serve
 * them stay public.
 *
 * Public and unauthenticated also means anyone can call them in a loop, and
 * the overview alone is seventeen counts over whole tables. Each result is
 * therefore kept for a minute per server instance: the dashboard is no less
 * true for being a minute old, and a refresh storm costs one set of queries.
 */

import { db } from '../db';
import { sql } from 'drizzle-orm';

const TTL_MS = 60_000;

export interface AnalyticsOverview {
  totalUsers: number; newUsers7: number; newUsers30: number;
  totalCommunities: number; totalProposals: number; directVoteProposals: number;
  decidedProposals: number; activeVotes: number; proposalsByStatus: Record<string, number>;
  totalBallots: number; totalAmendments: number; amendmentAcceptRate: number | null;
  totalDebate: number; totalSurveyPolls: number; totalSurveyResponses: number; conferences: number;
}
export interface ActivityDay { date: string; proposals: number; amendments: number; votes: number; debate: number }
export interface CommunityStats { id: number; name: string; democracyScore: number | null; members: number; proposals: number; decided: number }

export class AnalyticsRepository {
  private cache = new Map<string, { at: number; value: Promise<unknown> }>();

  /** Compute once per TTL; concurrent callers share the same computation. A failure is not kept. */
  private cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value as Promise<T>;
    const value = compute();
    this.cache.set(key, { at: Date.now(), value });
    value.catch(() => { if (this.cache.get(key)?.value === value) this.cache.delete(key); });
    return value;
  }

  /** Forget cached results (tests, or after a bulk change). */
  clearCache(): void {
    this.cache.clear();
  }

  overview(): Promise<AnalyticsOverview> {
    return this.cached('overview', async () => {
      const one = async (q: ReturnType<typeof sql>): Promise<number> => {
        const r: any = await db.execute(q);
        const rows = r.rows ?? r;
        return Number(rows[0]?.c ?? 0);
      };

      const [
        totalUsers, newUsers7, newUsers30,
        totalCommunities, totalProposals, directVoteProposals,
        decidedProposals, activeVotes,
        totalBallots, totalAmendments, acceptedAmendments, rejectedAmendments,
        totalDebate, totalSurveyPolls, totalSurveyResponses, conferences,
      ] = await Promise.all([
        one(sql`SELECT count(*) c FROM users`),
        one(sql`SELECT count(DISTINCT user_id) c FROM user_consents WHERE accepted_at > now() - interval '7 days'`),
        one(sql`SELECT count(DISTINCT user_id) c FROM user_consents WHERE accepted_at > now() - interval '30 days'`),
        one(sql`SELECT count(*) c FROM communities WHERE merged_into IS NULL`),
        one(sql`SELECT count(*) c FROM proposals WHERE status <> 'draft'`),
        one(sql`SELECT count(*) c FROM proposals WHERE track = 'vote' AND status <> 'draft'`),
        one(sql`SELECT count(*) c FROM proposals WHERE status = 'decided'`),
        one(sql`SELECT count(*) c FROM proposals WHERE status = 'voting'`),
        one(sql`SELECT count(*) c FROM proposal_votes WHERE superseded_by_id IS NULL AND erased_at IS NULL`),
        one(sql`SELECT count(*) c FROM proposal_amendments WHERE type <> 'sortition_revision'`),
        one(sql`SELECT count(*) c FROM proposal_amendments WHERE author_decision = 'accepted'`),
        one(sql`SELECT count(*) c FROM proposal_amendments WHERE author_decision = 'rejected'`),
        one(sql`SELECT (SELECT count(*) FROM debate_threads) + (SELECT count(*) FROM debate_arguments) c`),
        one(sql`SELECT count(*) c FROM survey_polls WHERE status IN ('live','closed')`),
        one(sql`SELECT count(*) c FROM survey_responses`),
        one(sql`SELECT count(*) c FROM livekit_rooms`),
      ]);

      const statusRows: any = await db.execute(
        sql`SELECT status, count(*) c FROM proposals WHERE status <> 'draft' GROUP BY status`,
      );
      const proposalsByStatus: Record<string, number> = {};
      for (const r of statusRows.rows ?? statusRows) proposalsByStatus[r.status] = Number(r.c);

      const reviewed = acceptedAmendments + rejectedAmendments;
      return {
        totalUsers, newUsers7, newUsers30,
        totalCommunities, totalProposals, directVoteProposals,
        decidedProposals, activeVotes, proposalsByStatus,
        totalBallots, totalAmendments,
        amendmentAcceptRate: reviewed > 0 ? acceptedAmendments / reviewed : null,
        totalDebate, totalSurveyPolls, totalSurveyResponses, conferences,
      };
    });
  }

  /** Daily activity for the last 30 days: proposals, amendments, ballots, debate posts. */
  activityTrends(): Promise<ActivityDay[]> {
    return this.cached('trends', async () => {
      // Table and column names are fixed in this file, never taken from a request.
      const daily = async (table: string, tsCol = 'created_at'): Promise<Map<string, number>> => {
        const r: any = await db.execute(sql.raw(
          `SELECT to_char(date(${tsCol}), 'YYYY-MM-DD') d, count(*) c
             FROM ${table}
            WHERE ${tsCol} > now() - interval '30 days'
            GROUP BY 1`,
        ));
        return new Map((r.rows ?? r).map((row: any) => [row.d, Number(row.c)]));
      };
      const [proposals, amendments, votes, threads, args_] = await Promise.all([
        daily('proposals'), daily('proposal_amendments'), daily('proposal_votes', 'cast_at'),
        daily('debate_threads'), daily('debate_arguments'),
      ]);

      const days: ActivityDay[] = [];
      const now = new Date();
      for (let i = 29; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 86400_000).toISOString().slice(0, 10);
        days.push({
          date: d,
          proposals: proposals.get(d) ?? 0,
          amendments: amendments.get(d) ?? 0,
          votes: votes.get(d) ?? 0,
          debate: (threads.get(d) ?? 0) + (args_.get(d) ?? 0),
        });
      }
      return days;
    });
  }

  /** The twenty largest communities: public identity fields and aggregate counts only. */
  communityLeaderboard(): Promise<CommunityStats[]> {
    return this.cached('communities', async () => {
      const r: any = await db.execute(sql`
        SELECT c.id, c.name, c.democracy_score,
               (SELECT count(*) FROM community_members m WHERE m.community_id = c.id) members,
               (SELECT count(*) FROM proposals p WHERE p.community_id = c.id AND p.status <> 'draft') proposals,
               (SELECT count(*) FROM proposals p WHERE p.community_id = c.id AND p.status = 'decided') decided
          FROM communities c
         WHERE c.merged_into IS NULL
         ORDER BY members DESC, proposals DESC
         LIMIT 20`);
      return (r.rows ?? r).map((row: any) => ({
        id: row.id,
        name: row.name,
        democracyScore: row.democracy_score != null ? Number(row.democracy_score) : null,
        members: Number(row.members),
        proposals: Number(row.proposals),
        decided: Number(row.decided),
      }));
    });
  }
}
