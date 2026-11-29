/**
 * Proposals Router
 *
 * Reading, writing and removing proposals: the lists, creating one (with the
 * tools that help draft it), editing a draft, deleting or withdrawing.
 *
 * The rest of a proposal's life is in the routers next to this one:
 * proposal-lifecycle (submitting and moving between phases), proposal-voting
 * (signals, ballots, receipts, results) and proposal-sortition (the jury).
 */
import type { Express } from 'express';
import express from 'express';
import { communityRepo, proposalRepo, userRepo } from '../storage';
import { requireAuth, requireConsent } from '../auth';
import { isThumbnailKey } from '../../shared/thumbnails';
import { canSubmitProposal, effectiveProposalPolicy } from '../../shared/community-settings';
import { INITIAL_PROPOSAL_STATE, PROPOSAL_TRACKS } from '@shared/proposal-lifecycle';
import { DEFAULT_PROPOSAL_KIND, MAX_COLLECTED_OPTIONS, QUESTION_MAX_CHARS, TEXT_MAX_CHARS, isProposalKind, kindCollectsOptions, kindRequiresOptions, kindRequiresText, proposalKindOf, refusalOptionLabel, textMaxChars, voteRulesFor, enabledKinds, type ProposalKind } from '@shared/proposal-kinds';
import { canViewCommunityContentById, requireProposalContentAccess, visibleCommunityIdSet } from '../utils/community-visibility';
import { compileProposal } from '../utils/proposal-compiler';
import { UnreadableDocumentError, documentText } from '../utils/document-text';
import { safeDecodeHeader } from '../utils/media-rules';
import { isLlmConfigured } from '../utils/llm-client';
import { reportRouteError } from '../utils/route-error';

const greekNumber = (n: number) => n.toLocaleString('el-GR');

/**
 * Why a title or a text is too long for its kind, or null. The form counts
 * and stops the author first; this is what they read if a text still arrives.
 */
function tooLongMessage(question: string, solution: string, kind: ProposalKind): string | null {
  if (question.length > QUESTION_MAX_CHARS) {
    return `Ο τίτλος μπορεί να έχει έως ${greekNumber(QUESTION_MAX_CHARS)} χαρακτήρες.`;
  }
  const max = textMaxChars(kind);
  if (solution.length > max) {
    return `Το κείμενο έχει ${greekNumber(solution.length)} χαρακτήρες· το όριο είναι ${greekNumber(max)}.`;
  }
  return null;
}

/**
 * May this member put a proposal into this community?
 *
 * A managed community can reserve proposal-writing for its admin team or
 * for the founder alone. Nothing else narrows: the same member still
 * debates, amends and votes on whatever is proposed.
 *
 * Returns null when allowed, or the message to refuse with.
 */
export async function proposalGate(communityId: number, userId: number): Promise<string | null> {
  const community = await communityRepo.getCommunity(communityId);
  if (!community) return "Community not found";
  const policy = effectiveProposalPolicy(community as any);
  if (policy === 'all_members') return null;
  const role = await communityRepo.getCommunityMemberRole(communityId, userId);
  const allowed = canSubmitProposal({
    policy,
    role,
    isCreator: (community as any).creatorId === userId,
  });
  if (allowed) return null;
  return policy === 'founder'
    ? "Only the founder may submit proposals in this community"
    : "Only the founder and administrators may submit proposals in this community";
}

export function registerProposalsRoutes(app: Express): void {
  // Drafts are private to their author until submitted for review — every
  // public read surface filters them out for other users.
  const visibleTo = (userId: number | undefined) =>
    (p: { status: string; authorId: number }) => p.status !== 'draft' || p.authorId === userId;

  app.get("/api/proposals", async (req: any, res) => {
    try {
      const { limit } = req.query;
      const all = await proposalRepo.getAllProposals(limit ? parseInt(limit as string) : undefined);
      // Global list respects per-community content visibility (public
      // communities plus the viewer's own memberships) and draft privacy.
      const visible = await visibleCommunityIdSet(all.map((p) => p.communityId), req.user?.id);
      res.json(await withAuthorHandles(all.filter((p) => visible.has(p.communityId)).filter(visibleTo(req.user?.id))));
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch proposals" });
    }
  });
  app.get("/api/communities/:communityId/proposals", async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.communityId);
      if (!(await canViewCommunityContentById(communityId, req.user?.id))) {
        return res.status(403).json({ message: "Members only", contentHidden: true });
      }
      const { status, category } = req.query;
      const proposals = await proposalRepo.getProposals(communityId, {
        status: status as string,
        category: category as string,
      });
      res.json(await withAuthorHandles(proposals.filter(visibleTo(req.user?.id))));
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch proposals" });
    }
  });
  /**
   * Attach the author's public handle to proposals.
   *
   * Proposals never carried any author identity, so every row on the site
   * read "User #6" while the forum beside it showed real names. One batched
   * query rather than a join in the repository: the same enrichment is needed
   * by several routes that build their lists differently.
   *
   * A missing row is a deleted account, whose arguments stay on the record —
   * the client falls back to the numeric label for those.
   */
  const withAuthorHandles = async <T extends { authorId: number }>(rows: T[]): Promise<(T & { authorName: string | null; authorUsername: string | null })[]> => {
    if (rows.length === 0) return [];
    const ids = [...new Set(rows.map((r) => r.authorId).filter((id) => typeof id === 'number'))];
    if (ids.length === 0) return rows.map((r) => ({ ...r, authorName: null, authorUsername: null }));
    const found = await userRepo.getPublicNames(ids);
    const byId = new Map(found.map((u) => [u.id, u]));
    // Both: the name is the label, the handle disambiguates two members who
    // share one. The client decides how much of that a given surface shows.
    return rows.map((r) => ({
      ...r,
      authorName: byId.get(r.authorId)?.name ?? null,
      authorUsername: byId.get(r.authorId)?.username ?? null,
    }));
  };


  app.post("/api/communities/:communityId/proposals", requireAuth, requireConsent, async (req: any, res) => {
    try {
      const communityId = parseInt(req.params.communityId);
      const userId = req.user!.id;
      // Check membership
      const isMember = await communityRepo.isCommunityMember(communityId, userId);
      if (!isMember) {
        return res.status(403).json({ message: "Must be a community member to submit proposals" });
      }
      const gate = await proposalGate(communityId, userId);
      if (gate) return res.status(403).json({ message: gate });
      const { question, category, track, votingDurationHours, deliberationDurationHours, ballotOptions, thumbnailKey } = req.body;
      if (req.body.kind !== undefined && !isProposalKind(req.body.kind)) {
        return res.status(400).json({ message: "kind must be 'decision', 'statute', 'election' or 'poll'" });
      }
      const kind = proposalKindOf(req.body.kind ?? DEFAULT_PROPOSAL_KIND);
      // An election or a poll may be nothing but its question and options.
      const solution = req.body.solution ?? (kindRequiresText(kind) ? undefined : '');
      if (!question || (kindRequiresText(kind) && !solution)) {
        return res.status(400).json({ message: "Question and solution are required" });
      }
      if (track !== undefined && !PROPOSAL_TRACKS.includes(track)) {
        return res.status(400).json({ message: "track must be 'deliberation' or 'vote'" });
      }
      // The community owns the range an author may choose within. Rejecting
      // out-of-range values here rather than clamping silently is what makes
      // the bound visible: the author learns the community's rule instead of
      // watching their number change without explanation.
      const community = await communityRepo.getCommunity(communityId);
      const inRange = (value: number, min: number | null | undefined, max: number | null | undefined) =>
        value >= (min ?? 1) && value <= (max ?? 8760);

      let durationHours: number | null = null;
      let deliberationHours: number | null = null;
      let customBallot: Array<{ id: string; label: string }> | null = null;
      if (track !== 'vote' && deliberationDurationHours !== undefined && deliberationDurationHours !== null && deliberationDurationHours !== '') {
        deliberationHours = Number(deliberationDurationHours);
        const min = (community as any)?.deliberationMinHours;
        const max = (community as any)?.deliberationMaxHours;
        if (!Number.isInteger(deliberationHours) || !inRange(deliberationHours, min, max)) {
          return res.status(400).json({
            message: `deliberationDurationHours must be ${min ?? 1}–${max ?? 8760} in this community`,
          });
        }
      }
      // The community's terms for this kind: whether members may start it
      // at all, and the range its voting period must fall in. The form only
      // offers what these allow; this is where they are actually held.
      const rules = voteRulesFor(community as unknown as Record<string, unknown>, kind);
      if (!rules.enabled) {
        return res.status(403).json({ message: `This community does not hold ${kind} votes` });
      }
      // Co-drafting an election or a poll collects candidacies or answers;
      // a community may switch that off for either. (The server default
      // track is still 'deliberation' for callers that predate the kind.)
      const codrafted = (track ?? 'deliberation') === 'deliberation';
      if (codrafted && kindCollectsOptions(kind) && !rules.codrafting) {
        return res.status(403).json({ message: `This community does not open a co-drafting phase for a ${kind}` });
      }
      // The voting length is the author's on either track: required on a
      // direct vote, optional after co-drafting (the community default then
      // applies), and inside the kind's range either way.
      if (track === 'vote' || (votingDurationHours !== undefined && votingDurationHours !== null && votingDurationHours !== '')) {
        durationHours = Number(votingDurationHours);
        const min = rules.minHours;
        const max = rules.maxHours;
        if (!Number.isInteger(durationHours) || !inRange(durationHours, min, max)) {
          return res.status(400).json({
            message: `votingDurationHours must be ${min}–${max} for a ${kind} in this community`,
          });
        }
      }
      // An election or a poll that collects its options may start with some
      // of its own; they go into the collected list, not straight onto the
      // ballot, which is built when the phase ends.
      let seedOptions: string[] = [];
      if (codrafted && kindCollectsOptions(kind) && Array.isArray(ballotOptions)) {
        seedOptions = ballotOptions
          .map((o: unknown) => (typeof o === 'string' ? o.replace(/\s+/g, ' ').trim() : ''))
          .filter((o: string) => o.length > 0);
        if (seedOptions.length > MAX_COLLECTED_OPTIONS || seedOptions.some((o) => o.length > 200)) {
          return res.status(400).json({ message: `Provide at most ${MAX_COLLECTED_OPTIONS} options of up to 200 characters` });
        }
        if (new Set(seedOptions.map((o) => o.toLowerCase())).size !== seedOptions.length) {
          return res.status(400).json({ message: "Ballot options must be distinct" });
        }
      }
      if (track === 'vote') {
        // Optional author-defined multiple choice. Empty/absent = classic
        // yes/no/abstain. A refusal option («Καμία αλλαγή», «Λευκό» on an
        // election) is always appended so voters can reject every option —
        // no forced-choice ballots.
        if (ballotOptions !== undefined && ballotOptions !== null) {
          if (!Array.isArray(ballotOptions)) {
            return res.status(400).json({ message: "ballotOptions must be an array of option labels" });
          }
          const labels = ballotOptions
            .map((o: unknown) => (typeof o === 'string' ? o.trim() : ''))
            .filter((o: string) => o.length > 0);
          if (labels.length > 0) {
            if (labels.length < 2 || labels.length > 10) {
              return res.status(400).json({ message: "Provide 2–10 ballot options" });
            }
            if (labels.some((o: string) => o.length > 200)) {
              return res.status(400).json({ message: "Each ballot option must be at most 200 characters" });
            }
            if (new Set(labels.map((o: string) => o.toLowerCase())).size !== labels.length) {
              return res.status(400).json({ message: "Ballot options must be distinct" });
            }
            customBallot = [
              ...labels.map((label: string, i: number) => ({ id: `opt_${i + 1}`, label })),
              { id: 'status_quo', label: refusalOptionLabel(kind) },
            ];
          }
        }
        if (!customBallot && kindRequiresOptions(kind)) {
          return res.status(400).json({ message: "An election needs at least two candidates" });
        }
      }
      if (typeof question !== "string" || typeof solution !== "string") {
        return res.status(400).json({ message: "Question and solution must be strings" });
      }
      const tooLong = tooLongMessage(question, solution, kind);
      if (tooLong) return res.status(400).json({ message: tooLong });
      const proposal = await proposalRepo.createProposal({
        communityId,
        authorId: userId,
        question,
        solution,
        category,
        status: INITIAL_PROPOSAL_STATE,
        track: track ?? 'deliberation',
        kind,
        votingDurationHours: durationHours,
        deliberationDurationHours: deliberationHours,
        ballotOptions: customBallot,
        // Presentation only. An unrecognised key is dropped rather than
        // rejected: a bad picture must never be the reason a proposal cannot
        // be filed.
        thumbnailKey: isThumbnailKey(thumbnailKey) ? thumbnailKey : null,
      });
      if (seedOptions.length > 0) {
        const { addOption } = await import('../utils/option-collection');
        for (const label of seedOptions) {
          await addOption({ proposalId: proposal.id, userId, label, isAuthorSeed: true });
        }
      }
      // Members are notified on submit (draft → deliberation), not here —
      // a draft is private to its author and shouldn't be announced.
      res.status(201).json(proposal);
    } catch (error) {
      console.error("create-proposal failed:", error);
      res.status(500).json({ message: "Failed to create proposal" });
    }
  });
  app.get("/api/proposals/:id", requireProposalContentAccess(), async (req: any, res) => {
    try {
      const proposal = await proposalRepo.getProposal(parseInt(req.params.id));
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      // A draft only exists for its author (and admins) — 404, not 403, so
      // the URL doesn't confirm the draft exists.
      if (proposal.status === 'draft' && proposal.authorId !== req.user?.id && !req.user?.isAdmin) {
        return res.status(404).json({ message: "Proposal not found" });
      }
      const [withHandle] = await withAuthorHandles([proposal as any]);
      res.json(withHandle);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch proposal" });
    }
  });
  app.patch("/api/proposals/:id", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.authorId !== req.user.id) return res.status(403).json({ message: "Not the author" });
      if (proposal.status !== 'draft') return res.status(409).json({ message: "Can only edit drafts" });
      // Only content fields are author-editable; same limits as create.
      const { question, solution, category } = req.body ?? {};
      const updates: Record<string, string> = {};
      if (question !== undefined) {
        if (typeof question !== "string" || question.length === 0) {
          return res.status(400).json({ message: "Question must be a non-empty string" });
        }
        updates.question = question;
      }
      if (solution !== undefined) {
        const textRequired = kindRequiresText(proposalKindOf((proposal as any).kind));
        if (typeof solution !== "string" || (textRequired && solution.length === 0)) {
          return res.status(400).json({ message: "Solution must be a non-empty string" });
        }
        updates.solution = solution;
      }
      const tooLong = tooLongMessage(updates.question ?? '', updates.solution ?? '', proposalKindOf((proposal as any).kind));
      if (tooLong) return res.status(400).json({ message: tooLong });
      if (category !== undefined) {
        if (typeof category !== "string") {
          return res.status(400).json({ message: "Category must be a string" });
        }
        updates.category = category;
      }
      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ message: "Nothing to update" });
      }
      const updated = await proposalRepo.updateProposal(proposalId, updates);
      res.json(updated);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to update proposal" });
    }
  });
  // The text of a document attached in the proposal form (see
  // utils/document-text.ts). Nothing is kept here: the form puts the text
  // into the proposal and uploads the file itself once the proposal exists.
  app.post("/api/proposals/document-text", requireAuth,
    express.raw({ type: '*/*', limit: '25mb' }),
    async (req: any, res) => {
      const buffer = req.body;
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        return res.status(400).json({ message: 'Δεν στάλθηκε αρχείο.' });
      }
      try {
        const text = await documentText(buffer, safeDecodeHeader(req.headers['x-file-name']));
        res.json({ text });
      } catch (err) {
        if (err instanceof UnreadableDocumentError) return res.status(422).json({ message: err.message });
        console.error('document-text failed:', err);
        res.status(500).json({ message: 'Δεν ήταν δυνατό να διαβαστεί το έγγραφο.' });
      }
    });
  // Lay a statute's text out in articles, so it can be voted article by
  // article (utils/statute-structurer.ts). The form offers it when a statute
  // has no articles the platform can read; the author checks the result.
  app.post("/api/proposals/statute-structure", requireAuth, async (req: any, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (text.length < 30 || text.length > TEXT_MAX_CHARS) {
      return res.status(400).json({ message: `Γράψτε από 30 έως ${greekNumber(TEXT_MAX_CHARS)} χαρακτήρες.` });
    }
    if (!isLlmConfigured()) return res.status(503).json({ message: 'Το AI δεν είναι διαθέσιμο αυτή τη στιγμή.' });
    try {
      const { structureStatute } = await import('../utils/statute-structurer');
      res.json({ text: await structureStatute(text) });
    } catch (err: any) {
      console.warn(`[statute-structurer] failed (${text.length} chars): ${err?.message ?? err}`);
      res.status(502).json({ message: 'Δεν ήταν δυνατό να χωριστεί σε άρθρα. Δοκιμάστε ξανά σε λίγο· το κείμενό σας έμεινε όπως ήταν.' });
    }
  });
  // AI-assisted drafting: natural-language intent → editable form fields.
  // Mirrors the poll compiler UX (/api/surveys). The result is a draft the
  // author edits before submitting — the validation gate still runs on submit.
  app.post("/api/proposals/compile", requireAuth, async (req: any, res) => {
    // Room for a whole pasted statute — the compiler is instructed to keep
    // pasted text verbatim, and the kind is not known until it has run.
    const intent = typeof req.body?.intent === 'string' ? req.body.intent.trim() : '';
    if (intent.length < 10 || intent.length > TEXT_MAX_CHARS) {
      return res.status(400).json({
        message: `Γράψτε από 10 έως ${greekNumber(TEXT_MAX_CHARS)} χαρακτήρες.`,
      });
    }
    if (!isLlmConfigured()) {
      return res.status(503).json({ message: 'AI drafting is not available' });
    }
    try {
      // Drafting for a community: only the kinds it holds.
      const communityId = Number.isInteger(req.body?.communityId) ? req.body.communityId : null;
      const community = communityId ? await communityRepo.getCommunity(communityId) : null;
      const draft = await compileProposal(intent, {
        allowedKinds: community ? enabledKinds(community as unknown as Record<string, unknown>) : undefined,
      });
      res.json(draft);
    } catch (err: any) {
      console.warn(`[proposal-compiler] drafting failed (${intent.length} chars): ${err?.message ?? err}`);
      res.status(502).json({ message: 'Η συμπλήρωση με AI δεν ολοκληρώθηκε: ο πάροχος AI δεν απάντησε. Δοκιμάστε ξανά σε λίγο· το κείμενό σας έμεινε όπως ήταν.' });
    }
  });


  /**
   * How many other people have invested in this proposal. Deletion is only
   * for proposals that are still "the author's": zero engagement. Anything
   * that reached the ballot, or that others amended/debated/signalled, is
   * community record — withdraw (archive) instead.
   */
  async function proposalEngagement(proposalId: number) {
    return proposalRepo.engagement(proposalId);
  }

  /**
   * Whether anyone has begun to vote: a ballot recorded, or an anonymous
   * ballot signed and waiting out its delay. Until then an open vote is a
   * mistake its author may still take back; from then on it is a record.
   */
  async function votingHasBegun(proposalId: number): Promise<boolean> {
    return proposalRepo.votingHasBegun(proposalId);
  }

  app.delete("/api/proposals/:id", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      const isAdmin = !!req.user.isAdmin;
      if (proposal.authorId !== req.user.id && !isAdmin) {
        return res.status(403).json({ message: "Only the author can delete this proposal" });
      }
      // A concluded ballot is a record for everyone, and so is an open one
      // the moment anyone has begun to vote in it. Before that, opening the
      // vote can still be taken back.
      if (proposal.status === 'decided') {
        return res.status(409).json({ message: "Ψηφισμένες προτάσεις δεν διαγράφονται — αποτελούν δημοκρατικό αρχείο." });
      }
      if (proposal.status === 'voting' && await votingHasBegun(proposalId)) {
        return res.status(409).json({ message: "Έχουν ήδη ψηφίσει μέλη, οπότε η ψηφοφορία δεν διαγράφεται — αποτελεί δημοκρατικό αρχείο." });
      }
      const eng = await proposalEngagement(proposalId);
      if (eng.votes > 0) {
        return res.status(409).json({ message: "Η πρόταση έχει ψήφους και δεν διαγράφεται." });
      }
      // Authors may hard-delete only engagement-free proposals; platform
      // admins may also delete engaged-but-unvoted ones (moderation).
      const engaged = eng.amendments + eng.support + eng.debate > 0;
      if (engaged && !isAdmin) {
        return res.status(409).json({
          message: "Άλλα μέλη έχουν συνεισφέρει (τροπολογίες/συζήτηση/στήριξη). Μπορείτε να την αποσύρετε — θα αρχειοθετηθεί χωρίς να χαθεί η συνεισφορά τους.",
          canWithdraw: true,
          engagement: eng,
        });
      }
      await proposalRepo.deleteProposal(proposalId);
      res.status(204).end();
    } catch (error) {
      console.error('delete proposal failed:', error);
      res.status(500).json({ message: "Failed to delete proposal" });
    }
  });

  // Withdraw (Απόσυρση): the author archives an engaged-but-fizzled
  // proposal. The record and everyone's contributions stay visible; it just
  // leaves the active lists. Not available once the ballot is open.
  app.post("/api/proposals/:id/withdraw", requireAuth, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.authorId !== req.user.id && !req.user.isAdmin) {
        return res.status(403).json({ message: "Only the author can withdraw this proposal" });
      }
      if (['decided', 'archived'].includes(proposal.status)
        || (proposal.status === 'voting' && await votingHasBegun(proposalId))) {
        return res.status(409).json({ message: "Η πρόταση δεν μπορεί να αποσυρθεί σε αυτή τη φάση." });
      }
      const { transitionProposal, triggerSideEffects } = await import('../utils/proposal-state-machine');
      const updated = await transitionProposal(proposal, 'archived');
      await triggerSideEffects(proposal.status as any, 'archived', updated);
      res.json(updated);
    } catch (error) {
      console.error('withdraw proposal failed:', error);
      res.status(500).json({ message: "Failed to withdraw proposal" });
    }
  });
}
