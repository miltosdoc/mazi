/**
 * Communities Router
 *
 * A community itself: the lists, creating one, its page and summary, its
 * settings (set by admins, or voted by members where the community governs
 * itself), community-wide sortition and the self-governance score.
 *
 * Who belongs is in community-members; removing a member is in
 * community-removals.
 */
import type { Express, Request, Response } from 'express';
import { communityRepo, proposalRepo, sortitionRepo, discoveryRepo, userRepo } from '../storage';
import { requireAuth } from '../auth';
import {
  sanitizeCommunityCreateInput,
  sanitizeCommunityUpdateInput,
  assertCommunityRanges,
  canSubmitProposal,
  effectiveProposalPolicy,
} from '@shared/community-settings';
import { buildCommunitySummary } from '@shared/community-summary';
import { registerDiscordRoutes } from './discord';
import { getCommunityJoinStatus } from '@shared/community-membership';
import { ACTIVE_PROPOSAL_STATES } from '@shared/activity-feed';
import {
  isActiveGovernableSettingKey,
  isGovernableSettingKey,
  parseGovernableSetting,
} from '@shared/governable-settings';
import { canViewCommunityContent, visibleCommunityIdSet } from '../utils/community-visibility';
import { reportRouteError } from '../utils/route-error';

export function registerCommunitiesRoutes(app: Express): void {
  // Discord sign-in and each community's Discord channel (routers/discord.ts).
  registerDiscordRoutes(app);

  // Pin or unpin a community to the top of the viewer's own lists.
  app.put('/api/communities/:id/pin', requireAuth, async (req: any, res: Response) => {
    try {
      const communityId = parseInt(req.params.id);
      if (!Number.isInteger(communityId)) return res.status(400).json({ message: 'Invalid community' });
      const pinned = req.body?.pinned === true;
      const row = await communityRepo.setPinned(communityId, req.user.id, pinned);
      if (!row) return res.status(404).json({ message: 'You are not a member of this community' });
      res.json({ pinnedAt: row.pinnedAt });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: 'Failed to pin community' });
    }
  });
  app.get("/api/communities", async (req, res) => {
    try {
      const userId = req.user?.id;
      const list = await communityRepo.getCommunities(userId);
      if (list.length === 0) return res.json(list);

      const ids = list.map((c) => c.id);

      // Member counts per community
      const memberCounts = await communityRepo.memberCounts(ids);

      // Latest proposal per community
      const latestRows = await proposalRepo.listForCommunities(ids, userId);
      const latestByCommunity = new Map<number, typeof latestRows[number]>();
      for (const row of latestRows) {
        if (!latestByCommunity.has(row.communityId)) {
          latestByCommunity.set(row.communityId, row);
        }
      }

      // Most popular proposal per community — by distinct supporters
      const supportByProposal = await proposalRepo.supporterCounts(latestRows.map((r) => r.id));

      const popularByCommunity = new Map<number, { id: number; question: string; supporters: number }>();
      for (const row of latestRows) {
        const supporters = supportByProposal.get(row.id) ?? 0;
        const current = popularByCommunity.get(row.communityId);
        if (!current || supporters > current.supporters) {
          popularByCommunity.set(row.communityId, {
            id: row.id,
            question: row.question,
            supporters,
          });
        }
      }

      // Proposal counts per community — the card of the new design states a
      // count next to the member count, and deriving it from latestRows would
      // undercount once that query grows a limit.
      const proposalCounts = await proposalRepo.countByCommunity(ids, userId);

      // Which of these the viewer has saved, in one query rather than one per
      // card.
      const savedIds = userId
        ? await discoveryRepo.bookmarkedIds(userId, 'community', ids)
        : new Set<number>();

      // Which of these the viewer belongs to. One query for the whole list —
      // the rails ask "my communities" of this same response rather than
      // calling isCommunityMember once per row.
      // The role comes back with the membership, not from a second pass:
      // the proposal policy needs it, and one query per row would turn the
      // directory into N queries.
      const viewerMemberRows = userId ? await communityRepo.membershipsOf(userId, ids) : [];
      const roleOf = new Map(viewerMemberRows.map((r) => [r.communityId, r.role ?? 'member']));
      const memberOf = new Set(viewerMemberRows.map((r) => r.communityId));
      const pinnedAt = new Map(viewerMemberRows.filter((r) => r.pinnedAt).map((r) => [r.communityId, r.pinnedAt]));
      // Only THIS viewer's pending state is exposed in the public directory.
      // Request messages and other applicants remain in the admin endpoint.
      const pendingIn = userId ? await communityRepo.pendingRequestCommunityIds(userId, ids) : new Set<number>();
      const activeStatuses = new Set<string>(ACTIVE_PROPOSAL_STATES);
      const activeCounts = new Map<number, number>();
      for (const row of latestRows) {
        if (activeStatuses.has(row.status)) activeCounts.set(row.communityId, (activeCounts.get(row.communityId) ?? 0) + 1);
      }

      // Members-only content stays out of the public directory: the row is
      // listed (name, description, member count), but proposal teasers are
      // only shown to viewers who may read the community's content.
      const visibleContent = await visibleCommunityIdSet(ids, userId);

      const enriched = list.map((c) => ({
        ...c,
        memberCount: memberCounts.get(c.id) ?? 0,
        proposalCount: proposalCounts.get(c.id) ?? 0,
        savedByViewer: savedIds.has(c.id),
        viewerIsMember: memberOf.has(c.id),
        viewerRole: roleOf.get(c.id) ?? null,
        viewerPinnedAt: pinnedAt.get(c.id) ?? null,
        viewerJoinStatus: getCommunityJoinStatus({
          isMember: memberOf.has(c.id),
          hasPendingRequest: pendingIn.has(c.id),
          joinPolicy: c.joinPolicy,
        }),
        activeProposalCount: visibleContent.has(c.id) ? (activeCounts.get(c.id) ?? 0) : 0,
        // So the compose picker can leave out communities that would refuse
        // the proposal after it was written.
        viewerCanPropose: memberOf.has(c.id) && canSubmitProposal({
          policy: effectiveProposalPolicy(c as any),
          role: roleOf.get(c.id),
          isCreator: (c as any).creatorId === userId,
        }),
        contentHidden: !visibleContent.has(c.id),
        latestProposal: visibleContent.has(c.id) && latestByCommunity.get(c.id)
          ? {
              id: latestByCommunity.get(c.id)!.id,
              question: latestByCommunity.get(c.id)!.question,
              status: latestByCommunity.get(c.id)!.status,
              createdAt: latestByCommunity.get(c.id)!.createdAt,
            }
          : null,
        mostPopularProposal: visibleContent.has(c.id) ? (popularByCommunity.get(c.id) ?? null) : null,
      }));

      res.json(enriched);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch communities" });
    }
  });
  app.post("/api/communities", requireAuth, async (req: any, res) => {
    try {
      const communitySettings = sanitizeCommunityCreateInput(req.body);
      // The community and its founder's membership are written together.
      const community = await communityRepo.createCommunityWithFounder({
        ...communitySettings,
        creatorId: req.user.id,
      });
      res.status(201).json(community);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to create community" });
    }
  });
  app.get("/api/communities/:id", async (req, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const community = await communityRepo.getCommunity(communityId);
      if (!community) return res.status(404).json({ message: "Community not found" });
      res.json(community);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch community" });
    }
  });
  app.get("/api/communities/:id/summary", async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const community = await communityRepo.getCommunity(communityId);
      if (!community) return res.status(404).json({ message: "Community not found" });
      const canViewContent = await canViewCommunityContent(community, req.user?.id);
      const [members, proposals] = await Promise.all([
        communityRepo.getCommunityMembers(communityId),
        canViewContent ? proposalRepo.getProposals(communityId) : Promise.resolve([]),
      ]);
      const currentUserRole = req.user?.id
        ? await communityRepo.getCommunityMemberRole(communityId, req.user.id)
        : undefined;
      // Drafts are private to their author — keep them out of the shared view.
      const visibleProposals = proposals.filter(
        (p) => p.status !== 'draft' || p.authorId === req.user?.id,
      );
      const authorIds = Array.from(new Set(visibleProposals.map((proposal) => proposal.authorId)));
      const authorRows = await userRepo.getPublicNames(authorIds);
      const authorLabels = new Map(authorRows.map((author) => [author.id, author.name || `@${author.username}`]));
      const summary = buildCommunitySummary(community, visibleProposals, members.length, currentUserRole, req.user?.id);
      res.json({
        ...summary,
        proposals: summary.proposals.map((proposal) => ({ ...proposal, authorLabel: authorLabels.get(proposal.authorId) ?? proposal.authorLabel })),
        contentHidden: !canViewContent,
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch community summary" });
    }
  });
  app.patch("/api/communities/:id", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const role = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (!role || (role !== 'admin' && role !== 'founder')) {
        return res.status(403).json({ message: "Not authorized" });
      }
      let communitySettings;
      try {
        communitySettings = sanitizeCommunityUpdateInput(req.body);
      } catch (validationError: any) {
        // A rejected setting is the caller's mistake, not a server fault.
        return res.status(400).json({ message: validationError?.message || "Invalid community settings" });
      }

      // Autonomous communities decide governable settings by liquid majority
      // vote. Direct admin edits to those keys are not allowed; only identity
      // and lifecycle fields (name, description, type) can be edited here.
      const existing = await communityRepo.getCommunity(communityId);
      if (!existing) return res.status(404).json({ message: "Community not found" });

      if (existing.type === 'autonomous') {
        const blocked = (Object.keys(communitySettings) as Array<keyof typeof communitySettings>)
          .filter((k) => isGovernableSettingKey(k));
        if (blocked.length > 0) {
          return res.status(409).json({
            message: "Autonomous communities decide these settings by member vote; use /setting-votes",
            blockedKeys: blocked,
          });
        }
        if (communitySettings.type && communitySettings.type !== existing.type && role !== 'founder') {
          return res.status(403).json({ message: "Only the founder can switch community type" });
        }
      }

      // A PATCH may carry only one half of a min/max pair, so the range has
      // to be judged against what the row will hold afterwards.
      try {
        assertCommunityRanges({ ...(existing as any), ...communitySettings });
      } catch (rangeError: any) {
        return res.status(400).json({ message: rangeError?.message || "Invalid setting range" });
      }

      const community = await communityRepo.updateCommunity(communityId, communitySettings);
      res.json(community);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to update community" });
    }
  });

  // ─── Liquid setting votes (autonomous communities) ─────────────────────────

  app.get("/api/communities/:id/setting-votes", async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const userId = req.user?.id;
      const rows = await communityRepo.listAllSettingTallies(communityId, userId);
      res.json(rows);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to load setting votes" });
    }
  });

  app.put("/api/communities/:id/setting-votes/:settingKey", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const settingKey = req.params.settingKey;
      // Retired keys stay known (PATCH still blocks admin edits to them) but
      // are off the ballot, so no new vote may be cast on one.
      if (!isActiveGovernableSettingKey(settingKey)) {
        return res.status(400).json({ message: "Unknown setting key" });
      }
      const isMember = await communityRepo.isCommunityMember(communityId, req.user.id);
      if (!isMember) return res.status(403).json({ message: "Members only" });

      let canonical: string;
      try {
        canonical = parseGovernableSetting(settingKey, req.body?.value);
      } catch (err) {
        return res.status(400).json({ message: err instanceof Error ? err.message : 'Invalid value' });
      }

      await communityRepo.upsertSettingVote(communityId, settingKey, req.user.id, canonical);
      const winner = await communityRepo.recomputeAutonomousSetting(communityId, settingKey);
      const tally = await communityRepo.tallySettingVotes(communityId, settingKey);
      res.json({ yourVote: canonical, currentValue: winner, tally });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to cast setting vote" });
    }
  });

  app.delete("/api/communities/:id/setting-votes/:settingKey", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const settingKey = req.params.settingKey;
      // Deliberately accepts retired keys too, so a vote cast before a setting
      // left the ballot can still be withdrawn.
      if (!isGovernableSettingKey(settingKey)) {
        return res.status(400).json({ message: "Unknown setting key" });
      }
      await communityRepo.removeSettingVote(communityId, settingKey, req.user.id);
      const winner = await communityRepo.recomputeAutonomousSetting(communityId, settingKey);
      const tally = await communityRepo.tallySettingVotes(communityId, settingKey);
      res.json({ yourVote: null, currentValue: winner, tally });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to clear setting vote" });
    }
  });

  // ─── Community-wide sortition and the self-governance score ─────
  app.post("/api/communities/:id/sortition", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const role = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (role !== 'admin' && role !== 'founder') {
        return res.status(403).json({ message: "Not authorized" });
      }
      const community = await communityRepo.getCommunity(communityId);
      if (!community) return res.status(404).json({ message: "Community not found" });
      const { size } = req.body;
      const mode = (community.sortitionMode ?? 'absolute') as 'absolute' | 'percentage';
      const responseHours = community.sortitionResponseHours ?? 72;
      // Caller can override the community's configured size; otherwise use it.
      const panelSize = typeof size === 'number' && size > 0
        ? size
        : (community.sortitionSize ?? 7);
      const { createSortitionBody } = await import('../utils/sortition');
      const result = await createSortitionBody(communityId, panelSize, { mode, responseHours });
      // Notify selected members
      try {
        const { notifySortitionMembers } = await import('../utils/notifications');
        const notified = await notifySortitionMembers(
          result.bodyId,
          communityId,
          null,
          responseHours,
        );
      } catch (notifError) {
        // Don't fail the sortition creation if notifications fail
      }
      res.status(201).json({
        ...result,
        redirectUrl: `/sortition/${result.bodyId}/ceremony`,
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to create sortition body" });
    }
  });
  app.get("/api/communities/:id/sortition/preview", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const isMember = await communityRepo.isCommunityMember(communityId, req.user.id);
      if (!isMember) {
        return res.status(403).json({ message: "Must be a community member" });
      }
      const community = await communityRepo.getCommunity(communityId);
      if (!community) return res.status(404).json({ message: "Community not found" });
      const { previewSortition } = await import('../utils/sortition');
      const { size } = req.query;
      const queryPanelSize = parseInt(size as string);
      const panelSize = Number.isFinite(queryPanelSize) && queryPanelSize > 0
        ? queryPanelSize
        : (community.sortitionSize ?? 7);
      const mode = (community.sortitionMode ?? 'absolute') as 'absolute' | 'percentage';
      const result = await previewSortition(communityId, panelSize, mode);
      res.json(result);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to preview sortition" });
    }
  });
  app.get("/api/communities/:id/sortition", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const role = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (role !== 'admin' && role !== 'founder') {
        return res.status(403).json({ message: "Not authorized" });
      }
      // Get all sortition bodies for this community
      const bodies = await sortitionRepo.listBodiesForCommunity(communityId);
      // Enrich with member counts
      const enriched = await Promise.all(
        bodies.map(async (body) => {
          const members = await sortitionRepo.getSortitionMembers(body.id);
          return {
            ...body,
            memberCount: members.length,
            members: members.map(m => ({ userId: m.userId, scoredAt: m.scoredAt })),
          };
        })
      );
      res.json(enriched);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to list sortition bodies" });
    }
  });
  // List sortition bodies across all communities the user is a member of.
  app.get("/api/communities/:id/democracy-score", async (req, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const community = await communityRepo.getCommunity(communityId);
      if (!community) {
        return res.status(404).json({ message: "Community not found" });
      }
      const { calculateDemocracyScore, getDemocracyGrade } = await import('../utils/democracy-score');
      const result = await calculateDemocracyScore(communityId);
      // Persist the score so the badge on the community dashboard reflects
      // the latest computation, not the seeded value.
      try {
        await communityRepo.updateCommunity(communityId, { democracyScore: String(result.score) });
      } catch {
        // Don't block the response if persistence fails.
      }
      res.json({
        ...result,
        grade: getDemocracyGrade(result.score),
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to calculate self-governance score" });
    }
  });
}
