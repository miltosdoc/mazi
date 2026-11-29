/**
 * Community Members Router
 *
 * Who belongs to a community: the member list, joining and join requests,
 * invitations (to one person or by link), leaving, and roles.
 */
import type { Express, Request } from 'express';
import { communityRepo, userRepo } from '../storage';
import { requireAuth } from '../auth';
import { activeRemoval, cooldownMessage } from '../utils/member-removal';
import { isMemberListPublic } from '../utils/community-visibility';
import { reportRouteError } from '../utils/route-error';

export function registerCommunityMemberRoutes(app: Express): void {
  app.get("/api/communities/:id/members", async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const community = await communityRepo.getCommunity(communityId);
      if (!community) return res.status(404).json({ message: "Community not found" });
      const rows = await communityRepo.listMembersWithProfile(communityId);

      // Hidden member lists still expose officeholders: whoever holds power
      // in the community stays publicly accountable. Members see everyone.
      if (!isMemberListPublic(community)) {
        const viewerIsMember = !!req.user?.id && rows.some((r) => r.userId === req.user.id);
        if (!viewerIsMember) {
          return res.json({
            membersHidden: true,
            memberCount: rows.length,
            members: rows.filter((r) => r.role === 'founder' || r.role === 'admin'),
          });
        }
      }
      res.json({ membersHidden: false, memberCount: rows.length, members: rows });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch members" });
    }
  });
  app.post("/api/communities/:id/members", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const userId = req.user!.id;
      const community = await communityRepo.getCommunity(communityId);
      if (!community) return res.status(404).json({ message: "Community not found" });

      const isMember = await communityRepo.isCommunityMember(communityId, userId);
      if (isMember) {
        return res.status(409).json({ message: "Already a member" });
      }

      const removal = await activeRemoval(communityId, userId);
      if (removal) {
        return res.status(403).json({ message: cooldownMessage(removal), rejoinAfter: removal.rejoinAfter });
      }

      const policy = community.joinPolicy ?? 'open';

      if (policy === 'invite_only') {
        return res.status(403).json({ message: "This community is invite-only — ask an admin for an invitation" });
      }

      if (policy === 'approval') {
        const existing = await communityRepo.getPendingJoinRequest(communityId, userId);
        if (existing) {
          return res.status(202).json({ status: 'pending', request: existing });
        }
        const message = typeof req.body?.message === 'string' ? req.body.message.slice(0, 500) : undefined;
        const request = await communityRepo.createJoinRequest(communityId, userId, message);
        return res.status(202).json({ status: 'pending', request });
      }

      const member = await communityRepo.addCommunityMember(communityId, userId);
      res.status(201).json(member);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to join community" });
    }
  });

  app.get("/api/communities/:id/join-requests", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const role = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (role !== 'admin' && role !== 'founder') {
        return res.status(403).json({ message: "Not authorized" });
      }
      const requests = await communityRepo.listPendingJoinRequests(communityId);
      if (requests.length === 0) return res.json([]);

      const userIds = Array.from(new Set(requests.map(r => r.userId)));
      const userRows = await userRepo.getPublicProfiles(userIds);
      const userById = new Map(userRows.map(u => [u.id, u]));

      res.json(requests.map(r => ({ ...r, user: userById.get(r.userId) ?? null })));
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch join requests" });
    }
  });

  app.post("/api/communities/:id/join-requests/:requestId/:decision", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const requestId = parseInt(req.params.requestId);
      const decision = req.params.decision === 'approve' ? 'approved' : req.params.decision === 'reject' ? 'rejected' : null;
      if (!decision) return res.status(400).json({ message: "Decision must be 'approve' or 'reject'" });

      const role = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (role !== 'admin' && role !== 'founder') {
        return res.status(403).json({ message: "Not authorized" });
      }

      // Verify ownership before changing state; an officer of one community
      // must not be able to decide another community's application by id.
      const request = await communityRepo.getPendingJoinRequestIn(communityId, requestId);
      if (!request) return res.status(404).json({ message: "Pending request not found" });
      if (decision === 'approved') {
        const removal = await activeRemoval(communityId, request.userId);
        if (removal) {
          return res.status(409).json({ message: `This person was removed and can rejoin after ${removal.rejoinAfter.toISOString().slice(0, 10)}. Lift the removal in the members list first.` });
        }
      }
      const decided = await communityRepo.decideJoinRequest(requestId, decision, req.user.id);
      if (!decided) return res.status(404).json({ message: "Pending request not found" });
      if (decided.communityId !== communityId) return res.status(400).json({ message: "Request does not belong to this community" });

      if (decision === 'approved') {
        const alreadyMember = await communityRepo.isCommunityMember(communityId, decided.userId);
        if (!alreadyMember) {
          await communityRepo.addCommunityMember(communityId, decided.userId);
        }
      }
      res.json(decided);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to update join request" });
    }
  });
  // ─── Invitations ───────────────────────────────────────────────────────────
  // The counterpart to joinPolicy 'invite_only', which by itself only turns
  // applicants away. Admins issue either a targeted invite (one named user, one
  // use, delivered as a notification) or a shareable link (redeemable up to
  // maxUses until it expires). Redemption works under any join policy — an
  // invitation is a decision the community already made.

  const INVITE_ROLES = ['member', 'admin'];
  const MAX_INVITE_DAYS = 365;

  /** Public view of an invite: never leaks the token to anyone but its holder. */
  const publicInvite = (invite: any, community: { id: number; name: string; description: string | null }) => ({
    token: invite.token,
    communityId: community.id,
    communityName: community.name,
    communityDescription: community.description,
    targeted: invite.invitedUserId != null,
    role: invite.role,
    message: invite.message,
    expiresAt: invite.expiresAt,
  });

  app.post("/api/communities/:id/invites", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      if (!Number.isFinite(communityId)) return res.status(400).json({ message: "Invalid community id" });

      const community = await communityRepo.getCommunity(communityId);
      if (!community) return res.status(404).json({ message: "Community not found" });

      const callerRole = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (callerRole !== 'admin' && callerRole !== 'founder') {
        return res.status(403).json({ message: "Only admins or the founder can invite" });
      }

      const { username, role, maxUses, expiresInDays, message } = req.body as {
        username?: string; role?: string; maxUses?: number; expiresInDays?: number; message?: string;
      };

      const grantedRole = role ?? 'member';
      if (!INVITE_ROLES.includes(grantedRole)) {
        return res.status(400).json({ message: "Role must be 'member' or 'admin'" });
      }

      // A named recipient turns this into a targeted invite. Resolving by
      // username rather than exposing a user-search endpoint keeps the member
      // directory of other communities out of reach.
      let invitedUserId: number | null = null;
      if (typeof username === 'string' && username.trim()) {
        const handle = username.trim().replace(/^@/, '');
        const target = await userRepo.getUserByUsername(handle);
        if (!target) return res.status(404).json({ message: "No user with that username" });

        if (await communityRepo.isCommunityMember(communityId, target.id)) {
          return res.status(409).json({ message: "That user is already a member" });
        }
        const removal = await activeRemoval(communityId, target.id);
        if (removal) {
          return res.status(409).json({ message: `This person was removed and can rejoin after ${removal.rejoinAfter.toISOString().slice(0, 10)}. Lift the removal in the members list first.` });
        }
        const outstanding = await communityRepo.getPendingInviteForUser(communityId, target.id);
        if (outstanding) {
          return res.status(409).json({ message: "That user already has a pending invitation" });
        }
        invitedUserId = target.id;
      }

      // Targeted invites are single-use by construction: they name one person.
      let uses = 1;
      if (invitedUserId === null) {
        const requested = Number(maxUses ?? 1);
        if (!Number.isInteger(requested) || (requested !== -1 && requested < 1)) {
          return res.status(400).json({ message: "maxUses must be -1 (unlimited) or a positive integer" });
        }
        uses = requested;
      }

      const days = expiresInDays === undefined || expiresInDays === null ? 14 : Number(expiresInDays);
      if (!Number.isInteger(days) || days < 1 || days > MAX_INVITE_DAYS) {
        return res.status(400).json({ message: `expiresInDays must be between 1 and ${MAX_INVITE_DAYS}` });
      }
      const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

      const invite = await communityRepo.createInvite({
        communityId,
        createdByUserId: req.user.id,
        invitedUserId,
        role: grantedRole,
        maxUses: uses,
        message: typeof message === 'string' ? message.slice(0, 500) : null,
        expiresAt,
      });

      if (invitedUserId !== null) {
        const { createNotification } = await import('../utils/notifications');
        await createNotification({
          userId: invitedUserId,
          type: 'community_invite',
          title: `Πρόσκληση στην κοινότητα «${community.name}»`,
          message: invite.message || `Ο/Η ${req.user.name || req.user.username} σε προσκαλεί να γίνεις μέλος.`,
          communityId,
          actionUrl: `/invite/${invite.token}`,
        });
      }

      res.status(201).json(invite);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to create invitation" });
    }
  });

  app.get("/api/communities/:id/invites", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const callerRole = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (callerRole !== 'admin' && callerRole !== 'founder') {
        return res.status(403).json({ message: "Not authorized" });
      }

      const invites = await communityRepo.listPendingInvites(communityId);
      if (invites.length === 0) return res.json([]);

      const targetIds = Array.from(new Set(invites.map(i => i.invitedUserId).filter((id): id is number => id != null)));
      const userById = new Map<number, { id: number; username: string; name: string | null; profilePicture: string | null }>();
      if (targetIds.length > 0) {
        const rows = await userRepo.getPublicProfiles(targetIds);
        rows.forEach(u => userById.set(u.id, u));
      }

      res.json(invites.map(i => ({
        ...i,
        invitedUser: i.invitedUserId != null ? (userById.get(i.invitedUserId) ?? null) : null,
      })));
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch invitations" });
    }
  });

  app.delete("/api/communities/:id/invites/:inviteId", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const inviteId = parseInt(req.params.inviteId);
      if (!Number.isFinite(communityId) || !Number.isFinite(inviteId)) {
        return res.status(400).json({ message: "Invalid community or invitation id" });
      }
      const callerRole = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (callerRole !== 'admin' && callerRole !== 'founder') {
        return res.status(403).json({ message: "Not authorized" });
      }
      const revoked = await communityRepo.revokeInvite(inviteId, communityId);
      if (!revoked) return res.status(404).json({ message: "Pending invitation not found" });
      res.json(revoked);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to revoke invitation" });
    }
  });

  // Lets the community page offer an "accept" button to someone who was invited
  // but never opened the link — the notification is easy to miss.
  app.get("/api/communities/:id/my-invite", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      if (!Number.isFinite(communityId)) return res.status(400).json({ message: "Invalid community id" });
      if (await communityRepo.isCommunityMember(communityId, req.user.id)) return res.json(null);
      const invite = await communityRepo.getPendingInviteForUser(communityId, req.user.id);
      res.json(invite ? { token: invite.token, role: invite.role, message: invite.message, expiresAt: invite.expiresAt } : null);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch invitation" });
    }
  });

  // Unauthenticated on purpose: someone following a link needs to see what they
  // are being invited to before deciding to sign in.
  app.get("/api/invites/:token", async (req: any, res) => {
    try {
      const invite = await communityRepo.getInviteByToken(req.params.token);
      if (!invite) return res.status(404).json({ message: "Invitation not found" });

      const community = await communityRepo.getCommunity(invite.communityId);
      if (!community) return res.status(404).json({ message: "Community not found" });

      const expired = invite.expiresAt != null && invite.expiresAt.getTime() <= Date.now();
      const exhausted = invite.maxUses !== -1 && invite.useCount >= invite.maxUses;
      const reason = invite.status === 'revoked' ? 'revoked'
        : expired ? 'expired'
        : (invite.status !== 'pending' || exhausted) ? 'used'
        : null;

      // A targeted invite must not reveal that it is addressed to someone else
      // beyond the fact itself, so the mismatch is reported only to a signed-in
      // caller who is not the recipient.
      const mismatched = invite.invitedUserId != null && req.user != null && req.user.id !== invite.invitedUserId;

      res.json({
        ...publicInvite(invite, community),
        valid: reason === null && !mismatched,
        reason: mismatched ? 'not_for_you' : reason,
        alreadyMember: req.user != null && await communityRepo.isCommunityMember(community.id, req.user.id),
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch invitation" });
    }
  });

  app.post("/api/invites/:token/accept", requireAuth, async (req: any, res) => {
    try {
      const preview = await communityRepo.getInviteByToken(req.params.token);
      if (!preview) return res.status(404).json({ message: "Invitation not found" });

      if (await communityRepo.isCommunityMember(preview.communityId, req.user.id)) {
        return res.status(409).json({ message: "Already a member" });
      }

      // Checked before redeeming so a removed member does not spend the token.
      const removal = await activeRemoval(preview.communityId, req.user.id);
      if (removal) {
        return res.status(403).json({ message: cooldownMessage(removal), rejoinAfter: removal.rejoinAfter });
      }

      // Single atomic gate — see redeemInvite. Anything that makes the token
      // unusable (revoked, expired, exhausted, addressed to someone else) comes
      // back as undefined rather than a row we would have to re-check.
      const invite = await communityRepo.redeemInvite(req.params.token, req.user.id);
      if (!invite) {
        return res.status(410).json({ message: "This invitation is no longer valid" });
      }

      try {
        await communityRepo.addCommunityMember(invite.communityId, req.user.id, invite.role);
      } catch (err) {
        // Unique index on (community, user): another request added them between
        // our membership check and here. Membership is the goal, so treat it as
        // success rather than stranding a spent invite.
        if (!await communityRepo.isCommunityMember(invite.communityId, req.user.id)) throw err;
      }

      res.status(201).json({ communityId: invite.communityId, role: invite.role });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to accept invitation" });
    }
  });


  app.delete("/api/communities/:id/members", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const userId = req.user!.id;
      // Founders can't leave — the community would be orphaned. They must
      // transfer or delete the community instead.
      const role = await communityRepo.getCommunityMemberRole(communityId, userId);
      if (role === 'founder') {
        return res.status(409).json({ message: "Founders cannot leave their community" });
      }
      await communityRepo.removeCommunityMember(communityId, userId);
      res.json({ success: true });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to leave community" });
    }
  });
  // Promote or demote a member's role. Caller must be admin or founder
  // of the community. Founder role is immutable.
  app.patch("/api/communities/:id/members/:userId", requireAuth, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.id);
      const targetUserId = parseInt(req.params.userId);
      if (!Number.isFinite(communityId) || !Number.isFinite(targetUserId)) {
        return res.status(400).json({ message: "Invalid community or user id" });
      }
      const { role } = req.body as { role?: string };
      if (role !== 'admin' && role !== 'member') {
        return res.status(400).json({ message: "Role must be 'admin' or 'member'" });
      }
      const callerRole = await communityRepo.getCommunityMemberRole(communityId, req.user.id);
      if (callerRole !== 'admin' && callerRole !== 'founder') {
        return res.status(403).json({ message: "Only admins or the founder can change roles" });
      }
      const targetRole = await communityRepo.getCommunityMemberRole(communityId, targetUserId);
      if (!targetRole) {
        return res.status(404).json({ message: "Target user is not a member" });
      }
      if (targetRole === 'founder') {
        return res.status(409).json({ message: "Founder role cannot be changed" });
      }
      if (targetUserId === req.user.id) {
        return res.status(409).json({ message: "Cannot change your own role" });
      }
      const updated = await communityRepo.updateMemberRole(communityId, targetUserId, role);
      res.json(updated);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to update member role" });
    }
  });
}
