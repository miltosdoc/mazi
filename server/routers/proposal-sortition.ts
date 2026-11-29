/**
 * Proposal Sortition Router
 *
 * The jury drawn for a proposal: who was drawn, their attendance, and the
 * text they compose.
 */
import type { Express } from 'express';
import { communityRepo, proposalRepo, sortitionRepo } from '../storage';
import { requireAuth } from '../auth';
import { requireProposalContentAccess } from '../utils/community-visibility';
import { reportRouteError } from '../utils/route-error';

export function registerProposalSortitionRoutes(app: Express): void {
  // ─── Sortition Routes ──────────────────────────────────────────
  app.get("/api/proposals/:id/attendance", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const summary = await sortitionRepo.getAttendanceSummary(proposalId);
      // Find the current user's sortition member id (if any) for this proposal
      const userId = req.user.id;
      const bodies = await sortitionRepo.listBodiesForProposal(proposalId);
      let userMemberId: number | null = null;
      let userAttendance: any = null;
      const seat = await sortitionRepo.findSeatForProposal(proposalId, userId);
      if (seat) {
        userMemberId = seat.id;
        userAttendance = await sortitionRepo.getAttendance(proposalId, seat.id) ?? null;
      }
      const responseDeadline = bodies[0]?.selectedAt
        ? new Date(new Date(bodies[0].selectedAt).getTime() + (bodies[0].responseHours ?? 72) * 60 * 60 * 1000).toISOString()
        : null;
      res.json({ summary, userMemberId, userAttendance, responseDeadline });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to get attendance" });
    }
  });
  app.post("/api/proposals/:id/attendance", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const { status, notes, memberId } = req.body ?? {};
      const allowed = ['accepted', 'declined', 'completed'];
      if (!allowed.includes(status)) {
        return res.status(400).json({ message: `status must be one of ${allowed.join(', ')}` });
      }
      // Resolve member id from current user if not supplied
      let resolvedMemberId = Number(memberId);
      if (!Number.isFinite(resolvedMemberId)) {
        const seat = await sortitionRepo.findSeatForProposal(proposalId, req.user.id);
        if (seat) resolvedMemberId = seat.id;
      }
      if (!Number.isFinite(resolvedMemberId)) {
        return res.status(403).json({ message: "Not a member of this proposal's sortition body" });
      }
      // Verify this member belongs to the requesting user
      const memberRow = await sortitionRepo.getSortitionMemberById(resolvedMemberId);
      if (!memberRow || memberRow.userId !== req.user.id) {
        return res.status(403).json({ message: "Not your assignment" });
      }
      const attendance = await sortitionRepo.upsertAttendance(proposalId, resolvedMemberId, status, notes);
      const summary = await sortitionRepo.getAttendanceSummary(proposalId);
      // Notify the proposal author when ≥50% confirm
      try {
        if (summary.confirmedPct >= 0.5 && summary.total > 0) {
          const proposal = await proposalRepo.getProposal(proposalId);
          if (proposal) {
            const { createNotification } = await import('../utils/notifications');
            await createNotification({
              userId: proposal.authorId,
              type: 'sortition_assigned',
              title: 'Sortition body confirmed',
              message: `${Math.round(summary.confirmedPct * 100)}% of selected members have confirmed attendance.`,
              proposalId,
              communityId: proposal.communityId,
              actionUrl: `/proposals/${proposalId}`,
            });
          }
        }
      } catch (e) {
        }
      res.json({ attendance, summary });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to update attendance" });
    }
  });
  // Snapshot of the sortition body for a proposal: who's on the jury,
  // how many have responded, deadline, status, the AI-pre-merged baseline.
  app.get("/api/proposals/:id/sortition-body", requireProposalContentAccess(), async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      const bodies = await sortitionRepo.listBodiesForProposal(proposalId);
      if (bodies.length === 0) {
        return res.json({ body: null, members: [], userIsMember: false, deadline: null, baseline: null });
      }
      const body = bodies[0];
      const memberRows = await sortitionRepo.listSeatsWithProfile(body.id);
      const userId = req.user?.id;
      const userIsMember = userId ? memberRows.some(m => m.userId === userId) : false;
      const deadline = body.selectedAt
        ? new Date(new Date(body.selectedAt).getTime() + (body.responseHours ?? 72) * 60 * 60 * 1000).toISOString()
        : null;
      const responded = memberRows.filter(m => m.responded).length;
      res.json({
        body: {
          id: body.id,
          status: body.status,
          purpose: body.purpose,
          size: body.size,
          responseHours: body.responseHours,
          selectedAt: body.selectedAt,
          completedAt: body.completedAt,
        },
        members: memberRows,
        respondedCount: responded,
        userIsMember,
        deadline,
        baseline: proposal.finalText ?? proposal.solution,
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch sortition body" });
    }
  });

  // Preview or recompute the AI-merged final text. Anyone can read; the
  // POST variant persists the result to finalText (author or admin only).
  app.get("/api/proposals/:id/merge-preview", requireProposalContentAccess(), async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const { aiMergeAmendments } = await import('../utils/ai-merger');
      const result = await aiMergeAmendments(proposalId);
      res.json(result);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to compute merge preview" });
    }
  });

  app.post("/api/proposals/:id/merge", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.authorId !== req.user.id) {
        const role = await communityRepo.getCommunityMemberRole(proposal.communityId, req.user.id);
        if (role !== 'admin' && role !== 'founder') {
          return res.status(403).json({ message: "Only the author or an admin can recompute the merge" });
        }
      }
      // The merge is frozen once final_review begins: from there the text
      // changes only via the constrained AI refine, and never mid-vote.
      if (['final_review', 'voting', 'decided', 'archived'].includes(proposal.status)) {
        return res.status(409).json({
          message: "Η συγχώνευση έχει κλειδώσει για αυτή τη φάση.",
          current_status: proposal.status,
        });
      }
      const { saveAiMergedFinalText } = await import('../utils/ai-merger');
      const result = await saveAiMergedFinalText(proposalId);
      res.json(result);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to save merge" });
    }
  });
}
