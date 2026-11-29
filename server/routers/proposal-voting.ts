/**
 * Proposal Voting Router
 *
 * Support signals, casting a ballot (open or anonymous), the receipts and
 * proofs that let a voter and an outsider check the count, and the results.
 *
 * The anonymous paths (/blind-key, /blind-sign, /anonymous-vote,
 * /verify-receipt) are the ones whose failures are counted but never logged:
 * see server/utils/route-error.ts.
 */
import type { Express } from 'express';
import { communityRepo, proposalRepo } from '../storage';
import { requireAuth, requireConsent } from '../auth';
import { awardPoints } from '../economy/points';
import { castProposalVoteSchema } from '@shared/schema';
import { BALLOT_CHOICE_MAX_LENGTH, validBallotChoices } from '@shared/schema';
import { decodeArticleChoice, isArticleBallot } from '@shared/article-ballot';
import { requireProposalContentAccess } from '../utils/community-visibility';
import { computeVoteResults } from '../utils/vote-results';
import { reportRouteError } from '../utils/route-error';
import { errorText, isUniqueViolation } from '../utils/db-errors';

/**
 * Whether a proposal's ballot takes this choice, or why not. A statute voted
 * article by article carries every answer in one choice string (see
 * shared/article-ballot.ts); every other ballot takes one of its ids.
 */
function ballotRefusal(proposal: { ballotOptions?: unknown; articleBallot?: unknown }, choice: string): string | null {
  if (isArticleBallot(proposal.articleBallot)) {
    return decodeArticleChoice(proposal.articleBallot, choice)
      ? null
      : 'Το ψηφοδέλτιο δεν ταιριάζει με τα άρθρα αυτής της ψηφοφορίας. Ανανεώστε τη σελίδα και ψηφίστε ξανά.';
  }
  const valid = validBallotChoices(proposal);
  return valid.includes(choice) ? null : `Choice must be one of: ${valid.join(', ')}`;
}

export function registerProposalVotingRoutes(app: Express): void {
  // ─── Support signals ────────────────────────────────────────────
  app.post("/api/proposals/:id/support", requireAuth, requireConsent, requireProposalContentAccess(), async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      const { type } = req.body; // 'support' or 'oppose'
      if (!type || !['support', 'oppose'].includes(type)) {
        return res.status(400).json({ message: "Type must be 'support' or 'oppose'" });
      }
      const support = await proposalRepo.getProposalSupport(proposalId);
      res.status(201).json(support);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to create support" });
    }
  });
  app.get("/api/proposals/:id/support", requireProposalContentAccess(), async (req: any, res) => {
    try {
      const userId = (req.user as any)?.id;
      const support = await proposalRepo.getProposalSupport(parseInt(req.params.id), userId);
      res.json(support);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch support" });
    }
  });
  // ─── Proposal Final Ratification Vote Routes ────────────────────
  // Cast a final ratification vote. Routed through the configured
  // VotingBackend (see server/voting/) — today's hash-chain backend records
  // an append-only SHA-256 chain; a future Helios backend would encrypt the
  // ballot and decrypt only the aggregate tally. The receipt shape is
  // backend-specific, but every backend returns one.
  app.post("/api/proposals/:id/vote", requireAuth, requireConsent, requireProposalContentAccess(), async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const parsed = castProposalVoteSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Invalid ballot choice",
          errors: parsed.error.flatten(),
        });
      }
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      const refusal = ballotRefusal(proposal as any, parsed.data.choice);
      if (refusal) return res.status(400).json({ message: refusal });
      if (proposal.status !== 'voting') {
        return res.status(409).json({
          message: "Proposal is not currently in the voting phase",
          current_status: proposal.status,
        });
      }
      // Anonymous-mode proposals MUST use the /blind-sign + /anonymous-vote
      // pair so the user_id never gets bound to the vote row.
      if (proposal.votingMode === 'anonymous') {
        return res.status(409).json({
          message: "This proposal uses anonymous voting — use /blind-sign + /anonymous-vote",
          voting_mode: 'anonymous',
        });
      }
      const isMember = await communityRepo.isCommunityMember(proposal.communityId, req.user.id);
      if (!isMember) {
        return res.status(403).json({ message: "Only community members may cast a final vote" });
      }
      const { getVotingBackend } = await import('../voting');
      const backend = getVotingBackend();
      const receipt = await backend.castSignedBallot({
        proposalId,
        userId: req.user.id,
        choice: parsed.data.choice,
        signature: req.body.signature,
      });
      // Participation Points: award one ballot's worth, once per (proposal, voter).
      await awardPoints({
        userId: req.user.id,
        actionKey: 'ratification_vote',
        refType: 'proposal',
        refId: proposalId,
      });
      res.status(201).json(receipt);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to cast vote" });
    }
  });

  // ─── Anonymous voting (blind-signed tokens, malicious-operator unlinkable) ──
  // See docs/compliance/04_ANONYMOUS_VOTING_DESIGN.md. Two-step flow:
  //   1. Authenticated voter requests a blind signature on a token they
  //      generated client-side. We record THAT they got a signature.
  //   2. Anyone (no auth) presents (token, signature, choice) to cast.
  //      We verify the signature, store (token, choice), no user_id.

  // Step 0: fetch the proposal's blind-signing public key. Idempotent —
  // generates the key on first call, returns it on every subsequent one.
  // Voter calls this before blind() so the math is well-defined; calling
  // it does NOT burn the one-blind-sig-per-voter quota.
  app.get("/api/proposals/:id/blind-key", async (req, res) => {
    try {
      const proposalId = parseInt(req.params.id, 10);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.votingMode !== 'anonymous') {
        return res.status(409).json({ message: "Proposal does not use anonymous voting" });
      }
      const { ensureKey } = await import('../utils/blind-sig-vault');
      const pub = await ensureKey(proposalId);
      res.json(pub);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch blind key" });
    }
  });

  // Step 1: blind-sign a voter-provided blinded value.
  app.post("/api/proposals/:id/blind-sign", requireAuth, requireConsent, async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id, 10);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const blinded: unknown = req.body?.blindedToken;
      if (typeof blinded !== 'string' || blinded.length === 0) {
        return res.status(400).json({ message: "blindedToken (base64) required" });
      }

      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      if (proposal.status !== 'voting') {
        return res.status(409).json({ message: "Proposal is not in the voting phase" });
      }
      if (proposal.votingMode !== 'anonymous') {
        return res.status(409).json({ message: "Proposal does not use anonymous voting" });
      }
      const isMember = await communityRepo.isCommunityMember(proposal.communityId, req.user.id);
      if (!isMember) {
        return res.status(403).json({ message: "Only community members may vote" });
      }

      // Validate the blinded value LOOKS like base64 of a positive bigint
      // before we touch the DB — saves a wasted issuance burn on garbage.
      let blindedBytes: Uint8Array;
      try {
        const { base64ToBytes } = await import('@shared/blind-sig');
        blindedBytes = base64ToBytes(blinded);
      } catch {
        return res.status(400).json({ message: "blindedToken must be valid base64" });
      }
      if (blindedBytes.length < 16 || blindedBytes.every(b => b === 0)) {
        return res.status(400).json({ message: "blindedToken is malformed" });
      }

      // Ensure key exists FIRST (outside the tx). Then in a single tx:
      // claim issuance + sign. If signing throws, the tx rolls back and
      // the user keeps their one-shot.
      const { ensureKey, loadPrivateKey } = await import('../utils/blind-sig-vault');
      const { signBlinded } = await import('@shared/blind-sig');
      const pub = await ensureKey(proposalId);

      let signature: string;
      try {
        // The key is read before the transaction opens. Reading it inside
        // meant every request held one connection (the transaction) while
        // waiting for a second one (the read): with as many voters at once as
        // the pool has connections, each held one and none could get another.
        const priv = await loadPrivateKey(proposalId);
        signature = await proposalRepo.issueBlindSignature(proposalId, req.user.id, () => signBlinded(blinded, priv));
      } catch (err: any) {
        if (isUniqueViolation(err)) {
          return res.status(409).json({ message: "You have already requested a signature for this proposal" });
        }
        if (/out of range/i.test(errorText(err))) {
          return res.status(400).json({ message: "blindedToken is out of valid RSA range for this key" });
        }
        throw err;
      }
      res.json({ signature, publicKey: pub });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to issue blind signature" });
    }
  });

  // Step 2: cast an anonymous vote. NO AUTH — would correlate with the
  // blind-sign request and defeat the property. Rate-limited per-IP by the
  // global /api/ limiter; the unique (proposal_id, vote_token) index is
  // the double-spend guard.
  app.post("/api/proposals/:id/anonymous-vote", async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id, 10);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const { token, preparedMsg, signature, choice } = req.body ?? {};
      if (typeof token !== 'string' || typeof preparedMsg !== 'string' || typeof signature !== 'string') {
        return res.status(400).json({ message: "token + preparedMsg + signature (base64) required" });
      }
      if (typeof choice !== 'string' || choice.length > BALLOT_CHOICE_MAX_LENGTH || !/^[a-z0-9_]+$/.test(choice)) {
        return res.status(400).json({ message: "invalid ballot choice" });
      }

      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      const anonRefusal = ballotRefusal(proposal as any, choice);
      if (anonRefusal) return res.status(400).json({ message: anonRefusal });
      if (proposal.status !== 'voting') {
        return res.status(409).json({ message: "Proposal is not in the voting phase" });
      }
      if (proposal.votingMode !== 'anonymous') {
        return res.status(409).json({ message: "Proposal does not use anonymous voting" });
      }

      const { ensureKey } = await import('../utils/blind-sig-vault');
      const { verify, base64ToBytes } = await import('@shared/blind-sig');
      const pub = await ensureKey(proposalId);
      const tokenBytes = base64ToBytes(token);
      const preparedMsgBytes = base64ToBytes(preparedMsg);
      const ok = await verify(tokenBytes, preparedMsgBytes, signature, pub);
      if (!ok) return res.status(400).json({ message: "Invalid signature on token" });

      // GDPR: Enforce time decoupling — reject votes cast before the
      // minimum cast time embedded in the token. The token is 40 bytes:
      // 32 random + 8 bytes of big-endian epoch milliseconds.
      // See docs/compliance/AUDIT_IDENTITY_VOTE_ANONYMITY.md §G2
      if (tokenBytes.length < 40) {
        return res.status(400).json({ message: "Token too short — missing expiry" });
      }
      const minCastTime = Number(new DataView(tokenBytes.buffer, tokenBytes.byteOffset + 32, 8).getBigUint64(0, false));
      if (Date.now() < minCastTime) {
        return res.status(409).json({
          message: "Token not yet valid — please wait before casting your vote",
          minCastTime,
        });
      }

      try {
        // B3: Use the vote-path DB connection (mazi_vote role) that
        // physically cannot read identity tables. Separation enforced by
        // PostgreSQL grants, not code convention.
        const result = await proposalRepo.castAnonymousBallot(proposalId, token, choice);
        res.status(201).json({
          voteId: result.id,
          rowHash: result.receipt.rowHash,
          prevHash: result.receipt.prevHash,
          castAt: result.receipt.castAt,
          backend: 'hash-chain',
          mode: 'anonymous',
        });
      } catch (err: any) {
        // Postgres unique-violation on (proposal_id, vote_token) → double-spend.
        if (isUniqueViolation(err)) {
          return res.status(409).json({ message: "This token has already been used" });
        }
        throw err;
      }
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to cast anonymous vote" });
    }
  });

  // Step 3 (optional): verify your own vote landed. Deniable receipt —
  // anyone holding a token can do this lookup, so a third party cannot
  // use the result to prove how you voted.
  // Choice-blind inclusion check: confirms a ballot fingerprint exists in
  // this proposal's chain WITHOUT revealing the choice. This is what the
  // downloadable receipt uses — a portable proof of "my ballot was counted"
  // that cannot double as proof of HOW someone voted (receipt-freeness:
  // choice-revealing artifacts enable coercion and vote-buying).
  app.get("/api/proposals/:id/receipt-inclusion", async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id, 10);
      const rowHash = typeof req.query?.rowHash === 'string' ? req.query.rowHash : '';
      if (!Number.isFinite(proposalId) || !/^[0-9a-f]{16,128}$/i.test(rowHash)) {
        return res.status(400).json({ message: "proposal id + rowHash required" });
      }
      const row = await proposalRepo.findBallotByRowHash(proposalId, rowHash);
      res.json(row ? { found: true, castAt: row.castAt } : { found: false });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to check inclusion" });
    }
  });

  app.get("/api/proposals/:id/verify-receipt", async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id, 10);
      const token = typeof req.query?.token === 'string' ? req.query.token : '';
      if (!Number.isFinite(proposalId) || !token) {
        return res.status(400).json({ message: "proposal id + token required" });
      }
      const row = await proposalRepo.findBallotByToken(proposalId, token);
      if (!row) return res.json({ found: false });
      // Never the choice: the token sits on the voter's device, and a
      // token → choice lookup would let a coercer demand the token and
      // learn the vote. Inclusion only, same as /receipt-inclusion.
      res.json({ found: true, castAt: row.castAt, rowHash: row.rowHash });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to verify receipt" });
    }
  });
  // Public election proof — backend-specific artifact a third party can
  // pin periodically to anchor the election externally.
  app.get("/api/proposals/:id/election/proof", async (req, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      const { getVotingBackend } = await import('../voting');
      const proof = await getVotingBackend().getProof({ proposalId });
      res.json(proof);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch election proof" });
    }
  });
  // External anchors: every publication of this proposal's head hash to the
  // anchor repository, with commit links, so a third party can compare the
  // server's claim with the public record. See docs/VOTE_CHAIN_ANCHORING.md.
  app.get("/api/proposals/:id/election/anchors", async (req, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      const { listAnchors, readAnchorConfig } = await import('../voting/chain-anchor');
      const cfg = readAnchorConfig();
      const anchors = await listAnchors(proposalId);
      res.json({
        configured: cfg !== null,
        remote: cfg ? `github:${cfg.repo}@${cfg.branch}` : null,
        file: cfg ? `https://github.com/${cfg.repo}/blob/${cfg.branch}/anchors/proposal-${proposalId}.jsonl` : null,
        anchors: anchors.map(a => ({
          phase: a.phase,
          headHash: a.headHash,
          total: a.total,
          verifyOk: a.verifyOk,
          capturedAt: a.capturedAt,
          prevAnchorHash: a.prevAnchorHash,
          anchorHash: a.anchorHash,
          commit: a.remoteCommit,
          url: a.remoteUrl,
          anchoredAt: a.anchoredAt,
          bitcoin: {
            status: a.otsStatus ?? 'none',
            blockHeight: a.otsBitcoinHeight,
            stampedAt: a.otsStampedAt,
            confirmedAt: a.otsUpgradedAt,
            proofUrl: a.otsRemoteUrl,
          },
        })),
      });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch anchors" });
    }
  });
  // Backend-internal consistency check. Returns ok=false with the first
  // inconsistency if tampering is detected.
  app.get("/api/proposals/:id/election/verify", async (req, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      const { getVotingBackend } = await import('../voting');
      const result = await getVotingBackend().verify({ proposalId });
      res.json(result);
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to verify election" });
    }
  });
  // Get aggregated final-vote results for a proposal.
  app.get("/api/proposals/:id/vote-results", requireProposalContentAccess(), async (req: any, res) => {
    try {
      const proposalId = parseInt(req.params.id);
      if (!Number.isFinite(proposalId)) {
        return res.status(400).json({ message: "Invalid proposal id" });
      }
      const proposal = await proposalRepo.getProposal(proposalId);
      if (!proposal) return res.status(404).json({ message: "Proposal not found" });
      // Source the tally from the active voting backend, not the hash-chain
      // table directly — so a private backend can seal it until close.
      const { getVotingBackend } = await import('../voting');
      const view = await getVotingBackend().getVoterView({
        proposalId,
        userId: (req.user as any)?.id,
      });
      res.json(await computeVoteResults(proposal, view));
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Failed to fetch vote results" });
    }
  });
}
