/**
 * Analytics Router — platform-wide aggregates over the real data model.
 * Aggregate counts only, nothing member-identifying, so the endpoints stay
 * public. The queries and their one-minute cache are in
 * server/storage/analytics.ts.
 */

import type { Express } from 'express';
import { analyticsRepo } from '../storage';
import { reportRouteError } from '../utils/route-error';

export function registerAnalyticsRoutes(app: Express): void {
  app.get('/api/analytics/overview', async (req, res) => {
    try {
      res.json(await analyticsRepo.overview());
    } catch (err) {
      reportRouteError(req, err);
      res.status(500).json({ error: 'Failed to fetch analytics overview' });
    }
  });

  // Daily activity for the last 30 days: proposals entering deliberation,
  // amendments, ballots, debate posts.
  app.get('/api/analytics/activity-trends', async (req, res) => {
    try {
      res.json(await analyticsRepo.activityTrends());
    } catch (err) {
      reportRouteError(req, err);
      res.status(500).json({ error: 'Failed to fetch activity trends' });
    }
  });

  // Community leaderboard: public identity fields + aggregate counts only.
  app.get('/api/analytics/communities', async (req, res) => {
    try {
      res.json(await analyticsRepo.communityLeaderboard());
    } catch (err) {
      reportRouteError(req, err);
      res.status(500).json({ error: 'Failed to fetch community stats' });
    }
  });
}
