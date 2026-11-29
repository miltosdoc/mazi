/**
 * Participation Points — redemption.
 *
 * Redemption converts points to EUR. It is honestly gated twice:
 *  - the economy phase must be past `pre_revenue` (the platform must have
 *    real revenue to back a payout), and
 *  - the member must have a confirmed email address — this, not the ledger,
 *    is what stops Sybil farming from cashing out.
 *
 * A request debits (holds) the points immediately and records a
 * `point_redemptions` row. An admin then approves + pays it (writing a
 * transparent `treasury_ledger` entry) or rejects it (refunding the hold).
 * Payout itself is a deliberate human step — no fake automation.
 */

import { pointsRepo, userRepo } from '../storage';
import { getEconomyPhase, getPointsPerEur, pointsToEur, redemptionOpen } from './config';

export type RedemptionDecision = 'approve' | 'reject' | 'pay';

export interface RedemptionResult {
  ok: boolean;
  reason?: 'invalid_amount' | 'phase_closed' | 'not_verified' | 'insufficient' | 'error';
  redemptionId?: number;
  eurAmount?: number;
}

/**
 * A confirmed email address — required before any redemption. This is a
 * placeholder for a real identity check: redemption pays money, and it is
 * closed (economy phase `pre_revenue`). Before it opens, decide how a payee
 * is identified.
 */
export async function isVerified(userId: number): Promise<boolean> {
  return Boolean((await userRepo.getUser(userId))?.emailVerifiedAt);
}

/** Request a redemption — phase- and verification-gated; debits on success. */
export async function requestRedemption(
  userId: number,
  points: number,
): Promise<RedemptionResult> {
  try {
    if (!Number.isInteger(points) || points <= 0) {
      return { ok: false, reason: 'invalid_amount' };
    }
    if (!redemptionOpen(await getEconomyPhase())) {
      return { ok: false, reason: 'phase_closed' };
    }
    if (!(await isVerified(userId))) {
      return { ok: false, reason: 'not_verified' };
    }

    const eurAmount = pointsToEur(points, await getPointsPerEur());

    // The points are held by a statement that applies only if the balance
    // covers them (see PointsRepository.holdForRedemption).
    const redemptionId = await pointsRepo.holdForRedemption(userId, points, eurAmount);
    if (redemptionId == null) return { ok: false, reason: 'insufficient' };
    return { ok: true, redemptionId, eurAmount };
  } catch (err) {
    console.error('requestRedemption failed:', err);
    return { ok: false, reason: 'error' };
  }
}

/** List redemptions — one user's own, or (no userId) all, newest first. */
export async function listRedemptions(userId?: number) {
  return pointsRepo.listRedemptions(userId);
}

/** Admin: approve / reject (refunds the hold) / pay (writes a treasury entry). */
export async function decideRedemption(
  id: number,
  decision: RedemptionDecision,
): Promise<{ ok: boolean; reason?: string }> {
  try {
    const r = await pointsRepo.getRedemption(id);
    if (!r) return { ok: false, reason: 'not_found' };

    // Each decision changes the status only from a state it may follow, in
    // the same transaction as its effect. Whoever comes second (a double
    // click, two administrators) finds it decided and changes nothing: no
    // second refund, no second payout.
    const done = decision === 'approve' ? await pointsRepo.approveRedemption(id)
      : decision === 'reject' ? await pointsRepo.rejectRedemption(id)
      : await pointsRepo.payRedemption(id);
    return done ? { ok: true } : { ok: false, reason: 'already_decided' };
  } catch (err) {
    console.error('decideRedemption failed:', err);
    return { ok: false, reason: 'error' };
  }
}

/** Public treasury totals — the platform's transparent ledger summary. */
export async function treasurySummary() {
  return pointsRepo.treasuryTotals();
}
