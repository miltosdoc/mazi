/**
 * Proposal Lifecycle Router
 *
 * Moving a proposal through its phases: submitting it (with validation),
 * the author's final review of the merged text, closing a vote, and the
 * explicit transitions an author or administrator may make.
 */
import type { Express } from 'express';
import { amendmentRepo, communityRepo, proposalRepo } from '../storage';
import { requireAuth } from '../auth';
import { isProposalState } from '@shared/proposal-lifecycle';
import { kindCollectsOptions, proposalKindOf, voteRulesFor } from '@shared/proposal-kinds';
import { requireProposalContentAccess } from '../utils/community-visibility';
import { isLlmConfigured } from '../utils/llm-client';
import { computeVoteResults } from '../utils/vote-results';
import { reportRouteError } from '../utils/route-error';
import { proposalGate } from './proposals';

export function registerProposalLifecycleRoutes(app: Express): void {
  app.post("/api/proposals/:id/submit", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.authorId !== req.user.id) return res.status(403).json({ message: "Not the author" });
      if (proposal.status !== 'draft') return res.status(409).json({ message: "Already submitted" });
      // Re-checked here and not only on create: a draft written while anyone
      // could propose must not become submittable after the community closed
      // proposal-writing.
      const submitGate = await proposalGate(proposal.communityId, req.user.id);
      if (submitGate) return res.status(403).json({ message: submitGate });
      // Same for the kind: a draft written before the community switched
      // this kind of vote off must not open a ballot anyway.
      const submitKind = proposalKindOf((proposal as any).kind);
      const submitCommunity = await communityRepo.getCommunity(proposal.communityId);
      if (!voteRulesFor(submitCommunity as unknown as Record<string, unknown>, submitKind).enabled) {
        return res.status(403).json({ message: `This community does not hold ${submitKind} votes` });
      }
      const { transitionProposal, triggerSideEffects } = await import('../utils/proposal-state-machine');

      // Direct-vote track: no deliberation — straight to the ballot with the
      // author's chosen duration. Mirrors /transition's concurrent-votes cap.
      if ((proposal as any).track === 'vote') {
        const community = await communityRepo.getCommunity(proposal.communityId);
        const cap = community?.maxConcurrentVotes ?? -1;
        if (cap > 0) {
          const active = await proposalRepo.getProposals(proposal.communityId, { status: 'voting' });
          if (active.length >= cap) {
            return res.status(409).json({
              message: `Community has reached its concurrent-votes cap (${cap}). Wait for an existing vote to finalize.`,
            });
          }
        }
        const live = await transitionProposal(proposal, 'voting');
        await triggerSideEffects('draft', 'voting', live);
        try {
          const { notifyNewProposal } = await import('../utils/notifications');
          await notifyNewProposal(proposal.id, proposal.communityId, proposal.question, proposal.authorId);
        } catch (notifyErr) {
          console.error('notifyNewProposal failed:', notifyErr);
        }
        return res.json({ ...live, validation: null });
      }
      // An election or a poll with co-drafting has no text for the AI to
      // check: it opens straight into collecting candidacies or answers.
      if (kindCollectsOptions(submitKind)) {
        if (!voteRulesFor(submitCommunity as unknown as Record<string, unknown>, submitKind).codrafting) {
          return res.status(403).json({ message: `This community does not open a co-drafting phase for a ${submitKind}` });
        }
        const open = await transitionProposal(proposal, 'community_signal');
        await triggerSideEffects('draft', 'community_signal', open);
        try {
          const { notifyNewProposal } = await import('../utils/notifications');
          await notifyNewProposal(proposal.id, proposal.communityId, proposal.question, proposal.authorId, {
            kind: submitKind, collecting: true,
          });
        } catch (notifyErr) {
          console.error('notifyNewProposal failed:', notifyErr);
        }
        return res.json({ ...open, validation: null });
      }
      // draft → review (validated by the state machine; archived states blocked).
      const inReview = await transitionProposal(proposal, 'review');      await triggerSideEffects(proposal.status, 'review', inReview);
      // ─── LLM Validation while the proposal sits in `review` ───────────────
      let llmScore: string | undefined;
      let llmFeedback: string | undefined;
      let llmValidatedAt: Date | undefined;
      let nextStatus: 'community_signal' | 'draft' | 'review' = 'review';
      let category: 'return' | 'sortition' | 'auto_approve' | null = null;
      let abuseKind: string | null = null;
      try {
        const { validateProposal } = await import('../utils/llm-validation');
        const result = await validateProposal(proposal.question, proposal.solution);
        llmScore = String(result.score);
        llmFeedback = result.feedback;
        llmValidatedAt = new Date();
        category = result.category;
        abuseKind = result.abuse?.kind ?? null;
        // Short deliberation flow mapping from review:
        // - return: review → draft. Only two things land here now: a Terms §6
        //   breach, or text the model could not read at all. Being incomplete,
        //   unproven or "just a question" is not grounds — the community
        //   answers those in deliberation, which is what deliberation is for.
        // - sortition / auto_approve: review → community_signal (the single
        //   amendments phase: members amend + vote, author accepts/rejects)
        //   A top score does not skip deliberation — see targetStateFor().
        nextStatus = result.category === 'return' ? 'draft' : 'community_signal';
        // Full result to the audit table. This used to be the background
        // validation job's job; it is this route's now that it is the only
        // validator on the submit path.
        try {
          await proposalRepo.recordValidation({ proposalId, ...result });
        } catch (histErr: any) {
          console.warn(`[validation] history insert failed for proposal ${proposalId}: ${histErr?.message}`);
        }
      } catch (llmError) {
        // Persist the failure on the row but leave it in `review` for manual handling.
        llmFeedback = 'Το σύστημα αξιολόγησης δεν ήταν διαθέσιμο. Η πρόταση θα εξεταστεί χειροκίνητα.';
        llmValidatedAt = new Date();
      }
      // Persist the LLM scoring on the in-review row first so the columns stay
      // populated even if the follow-up transition is skipped.
      const scored = await proposalRepo.updateProposal(proposalId, {
        llmScore,
        llmFeedback,
        llmValidatedAt,
      });
      let updated = scored;
      if (nextStatus !== 'review') {
        updated = await transitionProposal(scored, nextStatus);
        await triggerSideEffects('review', nextStatus, updated);
      }
      // The proposal became visible to the community just now (not at draft
      // creation) — announce it once it actually enters deliberation.
      if (nextStatus === 'community_signal') {
        try {
          const { notifyNewProposal } = await import('../utils/notifications');
          await notifyNewProposal(proposal.id, proposal.communityId, proposal.question, proposal.authorId);
        } catch (notifyErr) {
          console.error('notifyNewProposal failed:', notifyErr);
        }
      }
      res.json({
        ...updated,
        validation: {
          score: llmScore ? Number(llmScore) : null,
          feedback: llmFeedback,
          category,
          abuse: abuseKind,
        },
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to submit proposal" });
    }
  });
  // ─── Final review (short deliberation track) ─────────────────────────
  // The author accepts the AI-merged text (→ voting), or refines it through
  // a constrained AI edit that cannot dilute the incorporated amendments.

  app.post("/api/proposals/:id/final-review/accept", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.authorId !== req.user.id && !req.user.isAdmin) {
        return res.status(403).json({ message: "Only the author can accept the final text" });
      }
      // 3-step flow: during deliberation, acceptance is a recorded signal
      // (the phase still runs its course so amendment rights stay intact).
      if (proposal.status === 'community_signal') {
        const accepted = await proposalRepo.updateProposal(proposal.id, { authorAcceptedFinalAt: new Date() });
        return res.json(accepted);
      }
      if (proposal.status !== 'final_review') {
        return res.status(409).json({ message: "Proposal is not in final review" });
      }
      // Self-heal: if the merge crashed on phase entry, run it now so the
      // vote never opens on a null final text.
      if (!proposal.finalText) {
        try {
          const { prepareFinalReview } = await import('../utils/ai-merger');
          await prepareFinalReview(proposal.id);
        } catch (mergeErr: any) {
          console.warn(`[final-review] self-heal merge failed for ${proposal.id}: ${mergeErr?.message}`);
        }
      }
      const { transitionProposal, triggerSideEffects } = await import('../utils/proposal-state-machine');
      const updated = await transitionProposal(proposal, 'voting');
      await triggerSideEffects('final_review', 'voting', updated);
      res.json(updated);
    } catch (error) {
      console.error('final-review accept failed:', error);
      res.status(500).json({ message: "Failed to accept final text" });
    }
  });

  app.post("/api/proposals/:id/final-review/refine", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.authorId !== req.user.id) {
        return res.status(403).json({ message: "Only the author can refine the final text" });
      }
      if (proposal.status !== 'final_review' && proposal.status !== 'community_signal') {
        return res.status(409).json({ message: "Refinement is only available during deliberation or final review" });
      }
      const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim() : '';
      if (instruction.length < 3 || instruction.length > 500) {
        return res.status(400).json({ message: "instruction must be 3–500 characters" });
      }
      const { refineFinalText, prepareFinalReview } = await import('../utils/ai-merger');
      const { isLlmConfigured: llmUp } = await import('../utils/llm-client');
      if (!llmUp()) {
        return res.status(503).json({ message: "Η βελτίωση μέσω AI δεν είναι διαθέσιμη αυτή τη στιγμή." });
      }
      if (!proposal.finalText) {
        // First refine can land before any amendment triggered a merge.
        await prepareFinalReview(proposalId);
      }
      const finalText = await refineFinalText(proposalId, instruction);
      res.json({ finalText });
    } catch (error: any) {
      console.error('final-review refine failed:', error);
      res.status(500).json({ message: "Failed to refine final text" });
    }
  });

  // Read model for the final-review screen: merged text, what was
  // incorporated, and the alternatives that will stand on the ballot.
  app.get("/api/proposals/:id/final-review", requireProposalContentAccess(), async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      const rows = await amendmentRepo.getAmendments(proposalId);
      const alternatives = rows
        .filter(a => a.type === 'counter_proposal' && a.restyledText)
        .map(a => ({ id: a.id, optionId: `counter_${a.id}`, text: a.restyledText }));
      res.json({
        proposalId,
        status: proposal.status,
        finalText: proposal.finalText,
        ballotOptions: proposal.ballotOptions ?? null,
        alternatives,
        authorAcceptedFinalAt: (proposal as any).authorAcceptedFinalAt ?? null,
        authorRefineInstruction: (proposal as any).authorRefineInstruction ?? null,
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to load final review" });
    }
  });


  // Finalize the ratification vote and transition the proposal to `decided`
  app.post("/api/proposals/:id/finalize", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.status !== 'voting') {
        return res.status(409).json({
          message: "Only proposals in the voting phase can be finalized",
          current_status: proposal.status,
        });
      }
      if (proposal.authorId !== req.user.id) {
        const role = await communityRepo.getCommunityMemberRole(proposal.communityId, req.user.id);
        if (role !== 'admin' && role !== 'founder') {
          return res.status(403).json({ message: "Not authorized to finalize this proposal" });
        }
      }
      // Close the election with the active backend first: this triggers
      // trustee decryption + seals the published record for ElectionGuard,
      // and is a head read for the hash chain. The final tally then comes
      // from the backend, so finalize works the same for any backend.
      const { getVotingBackend } = await import('../voting');
      const backend = getVotingBackend();
      await backend.closeAndTally({ proposalId });
      const view = await backend.getVoterView({ proposalId });
      const results = await computeVoteResults(proposal, view);
      // Use the community's minParticipationPct + decisive-vote check.
      // Archive if quorum was not met, or if there are zero yes/no votes
      // (only abstains can't decide a yes/no outcome). Polls: see
      // computeVoteResults.
      const nextState = results.concludes ? 'decided' : 'archived';
      const { transitionProposal, triggerSideEffects } = await import('../utils/proposal-state-machine');
      let updated = await transitionProposal(proposal, nextState);
      if (results.ballotOptions && nextState === 'decided' && results.winner) {
        updated = await proposalRepo.updateProposal(proposalId, { winningOption: results.winner });
      }
      await triggerSideEffects(proposal.status, nextState, updated);
      // Seal the closed chain in the external anchor record right away rather
      // than waiting for the next ten-minute sweep.
      import('../utils/job-queue')
        .then(({ enqueueJob }) => enqueueJob({ type: 'chain_anchor', data: { proposalId }, priority: 'low' }))
        .catch(() => {});
      res.json({ proposal: updated, results });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to finalize proposal" });
    }
  });
  // ─── State Machine Routes ───────────────────────────────────────
  app.post("/api/proposals/:id/transition", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      let { newState } = req.body;
      if (!isProposalState(newState)) {
        return res.status(400).json({ message: "A valid canonical proposal state is required" });
      }
      if (!isProposalState(proposal.status)) {
        return res.status(409).json({
          message: `Proposal has legacy or invalid status: ${proposal.status}`,
          current_status: proposal.status,
        });
      }
      // Leaving co-drafting for the vote: the rule the deadline job applies
      // decides whether a jury writes the final text first (the community
      // chose a jury and members flagged a rejected amendment), so who
      // presses the button does not change the outcome. Everywhere else the
      // AI merge synthesizes and the vote opens directly. (AI is also the
      // automatic fallback when a jury cannot form or does not respond; see
      // job-handlers.)
      if (proposal.status === 'community_signal' && (newState === 'voting' || newState === 'sortition_synthesis')) {
        const { shouldDrawSynthesisJury } = await import('../utils/amendment-processor');
        newState = (await shouldDrawSynthesisJury(proposal)) ? 'sortition_synthesis' : 'voting';
      }
      // Import state machine
      const { transitionProposal, canTransition, getNextStates, triggerSideEffects } = await import('../utils/proposal-state-machine');
      // Validate transition
      if (!canTransition(proposal.status, newState)) {
        const valid = getNextStates(proposal.status);
        return res.status(409).json({
          message: `Invalid transition: ${proposal.status} → ${newState}`,
          valid_transitions: valid,
        });
      }
      // Check permissions
      if (proposal.authorId !== req.user.id) {
        const role = await communityRepo.getCommunityMemberRole(proposal.communityId, req.user.id);
        if (role !== 'admin' && role !== 'founder') {
          return res.status(403).json({ message: "Not authorized" });
        }
      }
      // A manual fast-forward out of deliberation must not silently discard
      // amendments nobody has reviewed. Before the phase deadline, the
      // advance is blocked while author decisions are outstanding; once the
      // deadline passes, unreviewed = dropped (same rule the automatic
      // advance applies).
      if (proposal.status === 'community_signal' && (newState === 'voting' || newState === 'sortition_synthesis')) {
        const deadlinePassed = (proposal as any).phaseDeadline
          && new Date((proposal as any).phaseDeadline).getTime() <= Date.now();
        if (!deadlinePassed) {
          const pending = { n: await amendmentRepo.countUndecided(proposalId) };
          if (pending.n > 0) {
            return res.status(409).json({
              message: `Υπάρχουν ${pending.n} τροπολογίες που εκκρεμούν για κρίση. Η πρόταση δεν μπορεί να προχωρήσει σε ψηφοφορία πριν κριθούν ή πριν λήξει η προθεσμία της φάσης.`,
              rejection_reason: 'pending_amendments',
              pendingAmendments: pending.n,
            });
          }
        }
      }
      // Enforce maxConcurrentVotes when entering the voting phase.
      if (newState === 'voting') {
        const community = await communityRepo.getCommunity(proposal.communityId);
        const cap = community?.maxConcurrentVotes ?? -1;
        if (cap > 0) {
          const active = await proposalRepo.getProposals(proposal.communityId, { status: 'voting' });
          if (active.length >= cap) {
            return res.status(409).json({
              message: `Community has reached its concurrent-votes cap (${cap}). Wait for an existing vote to finalize.`,
              maxConcurrentVotes: cap,
              activeVotes: active.length,
            });
          }
        }
      }
      const updated = await transitionProposal(proposal, newState);
      await triggerSideEffects(proposal.status, newState, updated);
      res.json(updated);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to transition proposal" });
    }
  });

  app.post("/api/proposals/:id/revalidate", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.authorId !== req.user.id) {
        return res.status(403).json({ message: "Only the author can request re-validation" });
      }
      const { validateProposal } = await import('../utils/llm-validation');
      const result = await validateProposal(proposal.question, proposal.solution);
      await proposalRepo.recordValidation({ proposalId, ...result });
      const updated = await proposalRepo.updateProposal(proposalId, {
        llmScore: String(result.score),
        llmFeedback: result.feedback,
        llmValidatedAt: new Date(),
        llmValidationRound: (proposal.llmValidationRound ?? 1) + 1,
      });
      res.json({
        proposal: updated,
        validation: {
          score: result.score,
          feedback: result.feedback,
          category: result.category,
          abuse: result.abuse?.kind ?? null,
          details: result.details,
        },
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to re-validate proposal" });
    }
  });
}
