/**
 * Sortition Timeout & Completion
 *
 * Handles deadline checks and completion of sortition bodies. Deadlines are
 * derived from `selectedAt + responseHours` (no separate `responseDeadline`
 * column).
 *
 * Wired up by the recurring `sortition_timeout` job in the queue worker.
 */

import { proposalRepo, sortitionRepo } from '../storage';
import { logOverrideSortitionTimeout } from './admin-action-logger';

// ─── Helpers ───────────────────────────────────────────────────────────────

function deriveDeadline(selectedAt: Date | null, responseHours: number | null): Date | null {
  if (!selectedAt) return null;
  const hours = responseHours ?? 72;
  return new Date(new Date(selectedAt).getTime() + hours * 60 * 60 * 1000);
}

// ─── Public API ────────────────────────────────────────────────────────────

/** Returns true if the body's deadline has passed (and the body is still active). */
export async function checkSortitionTimeout(bodyId: number): Promise<boolean> {
  const body = await sortitionRepo.getSortitionBody(bodyId);
  if (!body) return false;
  if (body.status !== 'active' && body.status !== 'selecting') return false;

  const deadline = deriveDeadline(body.selectedAt, body.responseHours);
  if (!deadline) return false;

  return Date.now() >= deadline.getTime();
}

/** Counts members of the body who have not yet responded. */
export async function getNonRespondingCount(bodyId: number): Promise<number> {
  return sortitionRepo.countNonResponders(bodyId);
}

/**
 * Mark the body as completed. Computes the average score from members who
 * responded and stores it on the linked proposal (if any). Returns the
 * computed average, or null when no scores were submitted.
 */
export async function completeSortitionBody(bodyId: number): Promise<number | null> {
  const body = await sortitionRepo.getSortitionBody(bodyId);
  if (!body) return null;

  const members = await sortitionRepo.getSortitionMembers(bodyId);
  const scores = members
    .filter(m => m.responded && m.score !== null && m.score !== undefined)
    .map(m => parseFloat(m.score as unknown as string))
    .filter(n => Number.isFinite(n));

  const average = scores.length > 0
    ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10
    : null;

  await sortitionRepo.completeSortitionBody(bodyId);

  if (body.proposalId && average !== null) {
    await proposalRepo.updateProposal(body.proposalId, { sortitionAvgScore: String(average), updatedAt: new Date() });
  }

  return average;
}

/**
 * Override the deadline by adjusting `selectedAt` (deadline = selectedAt +
 * responseHours). Logs the action to the admin audit trail.
 */
export async function overrideSortitionDeadline(
  bodyId: number,
  newDeadline: Date,
  adminUserId: number,
  reason: string,
): Promise<void> {
  const body = await sortitionRepo.getSortitionBody(bodyId);
  if (!body) throw new Error('Sortition body not found');

  const responseHours = body.responseHours ?? 72;
  const newSelectedAt = new Date(newDeadline.getTime() - responseHours * 60 * 60 * 1000);

  await sortitionRepo.setSelectedAt(bodyId, newSelectedAt);

  await logOverrideSortitionTimeout(
    adminUserId,
    body.communityId,
    bodyId,
    newDeadline,
    reason,
  );
}
