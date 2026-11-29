/**
 * Member removal: the server side of shared/member-removal.ts.
 *
 *  - removeMember()       carries out a removal (admin action or passed vote)
 *  - activeRemoval()      the cooldown that blocks someone from rejoining
 *  - openRemovalVote() / castRemovalBallot() / settleRemovalVote()
 *                         the autonomous-community vote
 *  - sweepRemovalVotes()  settles votes whose deadline passed (job worker)
 */

import { communityRepo, memberRemovalRepo, userRepo } from '../storage';
import type { CommunityRemoval, CommunityRemovalVote } from '@shared/schema';
import {
  REJOIN_COOLDOWN_DAYS,
  REMOVAL_VOTE_DAYS,
  REVOTE_COOLDOWN_DAYS,
  addDays,
  removalOutcome,
  removalQuorum,
  type RemovalChoice,
} from '@shared/member-removal';
import { isGovernableSettingKey, type GovernableSettingKey } from '@shared/governable-settings';

export class RemovalError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ─── Cooldown ───────────────────────────────────────────────────────────────

/** The removal that still keeps this user out of the community, if any. */
export async function activeRemoval(communityId: number, userId: number): Promise<CommunityRemoval | null> {
  return memberRemovalRepo.activeRemoval(communityId, userId);
}

/** The message shown to someone turned away by a cooldown. */
export function cooldownMessage(removal: CommunityRemoval): string {
  const until = removal.rejoinAfter.toISOString().slice(0, 10);
  return `You were removed from this community and can rejoin after ${until}.`;
}

/** Lift a cooldown early (managed communities, admin action). */
export async function liftRemoval(communityId: number, removalId: number, byUserId: number): Promise<boolean> {
  return memberRemovalRepo.liftRemoval(communityId, removalId, byUserId);
}

// ─── Carrying out a removal ─────────────────────────────────────────────────

interface RemoveParams {
  communityId: number;
  userId: number;
  reason: string;
  /** Admin who removed them; null when a vote did. */
  removedByUserId: number | null;
  voteId?: number | null;
}

/**
 * Remove a member and everything that would let them keep acting as one
 * (one transaction, see MemberRemovalRepository.applyRemoval), then recount
 * the settings they had voted on and tell them.
 */
export async function removeMember(params: RemoveParams): Promise<CommunityRemoval> {
  const { communityId } = params;
  const { removal, settingKeys } = await memberRemovalRepo.applyRemoval({
    ...params,
    rejoinAfter: addDays(new Date(), REJOIN_COOLDOWN_DAYS),
  });

  // Recount the settings they had voted on, now without them.
  for (const key of settingKeys) {
    if (!isGovernableSettingKey(key)) continue;
    try {
      await communityRepo.recomputeAutonomousSetting(communityId, key as GovernableSettingKey);
    } catch (err: any) {
      console.warn(`[removal] recount of ${key} in community ${communityId} failed: ${err?.message}`);
    }
  }

  await notifyRemoved(removal);
  return removal;
}

async function communityName(communityId: number): Promise<string> {
  return (await communityRepo.getCommunity(communityId))?.name ?? '';
}

async function notifyRemoved(removal: CommunityRemoval): Promise<void> {
  try {
    const { createNotification } = await import('./notifications');
    const name = await communityName(removal.communityId);
    const until = removal.rejoinAfter.toISOString().slice(0, 10);
    await createNotification({
      userId: removal.userId,
      type: 'community_membership',
      title: `Αφαιρεθήκατε από την κοινότητα «${name}»`,
      message: `${removal.voteId ? 'Με ψηφοφορία των μελών.' : 'Από τη διαχείριση της κοινότητας.'} Αιτιολογία: ${removal.reason}\nΜπορείτε να ξαναγίνετε μέλος μετά τις ${until}.`,
      communityId: removal.communityId,
      actionUrl: `/communities/${removal.communityId}`,
    });
  } catch (err: any) {
    console.warn(`[removal] notification for removal ${removal.id} failed: ${err?.message}`);
  }
}

// ─── Removal votes (autonomous communities) ─────────────────────────────────

export async function openRemovalVote(params: {
  communityId: number;
  targetUserId: number;
  openedByUserId: number;
  reason: string;
}): Promise<CommunityRemovalVote> {
  const { communityId, targetUserId } = params;

  const failedAt = await memberRemovalRepo.lastRejectedSince(communityId, targetUserId, addDays(new Date(), -REVOTE_COOLDOWN_DAYS));
  if (failedAt) {
    const until = addDays(failedAt, REVOTE_COOLDOWN_DAYS).toISOString().slice(0, 10);
    throw new RemovalError(409, `A vote to remove this member failed recently. A new one can start after ${until}.`);
  }

  // Whoever opens the vote is voting yes: the vote and that ballot are
  // written together.
  const now = new Date();
  const vote = await memberRemovalRepo.openVote({ ...params, createdAt: now, closesAt: addDays(now, REMOVAL_VOTE_DAYS) });
  if (!vote) throw new RemovalError(409, 'A vote to remove this member is already open.');

  await notifyVoteOpened(vote);
  // A tiny community may already be decided by the opener's own vote.
  await settleRemovalVote(vote.id);
  return vote;
}

async function notifyVoteOpened(vote: CommunityRemovalVote): Promise<void> {
  try {
    const { createNotification } = await import('./notifications');
    const name = await communityName(vote.communityId);
    const target = await userRepo.getUser(vote.targetUserId);
    const targetLabel = target?.name || `@${target?.username ?? ''}`;
    const actionUrl = `/communities/${vote.communityId}?tab=members`;

    await createNotification({
      userId: vote.targetUserId,
      type: 'community_membership',
      title: `Ψηφοφορία για την αφαίρεσή σας από την κοινότητα «${name}»`,
      message: `Αιτιολογία: ${vote.reason}\nΜπορείτε να απαντήσετε· τα μέλη θα δουν την απάντησή σας πριν ψηφίσουν.`,
      communityId: vote.communityId,
      actionUrl,
    });

    const voters = (await memberRemovalRepo.eligibleVoterIds(vote)).filter((id) => id !== vote.openedByUserId);
    for (const userId of voters) {
      await createNotification({
        userId,
        type: 'community_membership',
        title: `Ψηφοφορία: αφαίρεση του μέλους ${targetLabel} από την κοινότητα «${name}»`,
        message: `Αιτιολογία: ${vote.reason}`,
        communityId: vote.communityId,
        actionUrl,
      });
    }
  } catch (err: any) {
    console.warn(`[removal] vote ${vote.id} notifications failed: ${err?.message}`);
  }
}

export async function getRemovalVote(voteId: number): Promise<CommunityRemovalVote | null> {
  return memberRemovalRepo.getVote(voteId);
}

export async function castRemovalBallot(vote: CommunityRemovalVote, userId: number, choice: RemovalChoice): Promise<void> {
  if (vote.status !== 'open') throw new RemovalError(409, 'This vote has closed.');
  if (userId === vote.targetUserId) throw new RemovalError(403, 'You cannot vote on your own removal.');
  const eligible = await memberRemovalRepo.eligibleVoterIds(vote);
  if (!eligible.includes(userId)) {
    throw new RemovalError(403, 'Only members who had joined before this vote opened can take part.');
  }
  await memberRemovalRepo.upsertBallot(vote.id, userId, choice);
  await settleRemovalVote(vote.id);
}

export async function setRemovalResponse(vote: CommunityRemovalVote, userId: number, text: string): Promise<void> {
  if (vote.status !== 'open') throw new RemovalError(409, 'This vote has closed.');
  if (userId !== vote.targetUserId) throw new RemovalError(403, 'Only the member concerned can respond.');
  await memberRemovalRepo.setTargetResponse(vote.id, text || null);
}

export async function cancelRemovalVote(vote: CommunityRemovalVote, userId: number): Promise<void> {
  if (vote.status !== 'open') throw new RemovalError(409, 'This vote has closed.');
  if (userId !== vote.openedByUserId) throw new RemovalError(403, 'Only the member who opened the vote can withdraw it.');
  await memberRemovalRepo.cancelVote(vote.id);
}

/**
 * Settle the vote if its result can no longer change, or its deadline has
 * passed. Safe to call any number of times, from any number of places: only
 * the call that flips status away from 'open' acts on the result.
 */
export async function settleRemovalVote(voteId: number): Promise<CommunityRemovalVote['status']> {
  const vote = await memberRemovalRepo.getVote(voteId);
  if (!vote || vote.status !== 'open') return vote?.status ?? 'cancelled';

  const community = await communityRepo.getCommunity(vote.communityId);
  const eligible = await memberRemovalRepo.eligibleVoterIds(vote);
  const { yes, no } = await memberRemovalRepo.countBallots(vote.id, eligible);
  const outcome = removalOutcome(
    { yes, no, eligible: eligible.length, minParticipationPct: community?.minParticipationPct },
    vote.closesAt.getTime() <= Date.now(),
  );
  if (outcome === 'open') return 'open';

  const decided = await memberRemovalRepo.decideVote(vote.id, outcome, { yes, no, eligible: eligible.length });
  if (!decided) return 'open';

  if (outcome === 'passed') {
    if (await communityRepo.isCommunityMember(vote.communityId, vote.targetUserId)) {
      await removeMember({
        communityId: vote.communityId,
        userId: vote.targetUserId,
        reason: vote.reason,
        removedByUserId: null,
        voteId: vote.id,
      });
    }
  } else {
    await notifyVoteFailed(decided);
  }
  return outcome;
}

async function notifyVoteFailed(vote: CommunityRemovalVote): Promise<void> {
  try {
    const { createNotification } = await import('./notifications');
    const name = await communityName(vote.communityId);
    for (const userId of [vote.targetUserId, vote.openedByUserId].filter((id): id is number => id != null)) {
      await createNotification({
        userId,
        type: 'community_membership',
        title: `Η ψηφοφορία αφαίρεσης στην κοινότητα «${name}» δεν πέρασε`,
        message: `Υπέρ ${vote.yesCount}, κατά ${vote.noCount}. Χρειαζόταν πλειοψηφία ⅔ των ψήφων.`,
        communityId: vote.communityId,
        actionUrl: `/communities/${vote.communityId}?tab=members`,
      });
    }
  } catch (err: any) {
    console.warn(`[removal] vote ${vote.id} outcome notification failed: ${err?.message}`);
  }
}

/** Settle every open vote whose deadline has passed. */
export async function sweepRemovalVotes(): Promise<number> {
  const due = await memberRemovalRepo.overdueVoteIds();
  for (const id of due) {
    try {
      await settleRemovalVote(id);
    } catch (err: any) {
      console.warn(`[removal] settling vote ${id} failed: ${err?.message}`);
    }
  }
  return due.length;
}

// ─── What members see ───────────────────────────────────────────────────────

type UserLabel = { id: number; username: string; name: string | null; profilePicture: string | null };

async function labelsFor(ids: Array<number | null | undefined>): Promise<Map<number, UserLabel>> {
  const unique = Array.from(new Set(ids.filter((id): id is number => typeof id === 'number')));
  const rows = await userRepo.getPublicProfiles(unique);
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * Open and recent removal votes plus the removal log, for a member's eyes.
 * Only totals are shown; who voted which way is never exposed.
 */
export async function removalOverview(communityId: number, viewerId: number) {
  // Settle anything overdue so nobody sees a vote past its deadline as open.
  for (const id of await memberRemovalRepo.overdueVoteIds(communityId)) await settleRemovalVote(id).catch(() => {});

  const community = await communityRepo.getCommunity(communityId);
  const votes = await memberRemovalRepo.listRecentVotes(communityId, 30);
  const removals = await memberRemovalRepo.listRemovals(communityId, 50);

  const labels = await labelsFor([
    ...votes.flatMap((v) => [v.targetUserId, v.openedByUserId]),
    ...removals.flatMap((r) => [r.userId, r.removedByUserId]),
  ]);
  const myChoices = await memberRemovalRepo.ownChoices(votes.map((v) => v.id), viewerId);

  const voteViews = [];
  for (const v of votes) {
    let yes = v.yesCount, no = v.noCount, eligibleCount = v.eligibleCount;
    let canVote = false;
    if (v.status === 'open') {
      const eligible = await memberRemovalRepo.eligibleVoterIds(v);
      ({ yes, no } = await memberRemovalRepo.countBallots(v.id, eligible));
      eligibleCount = eligible.length;
      canVote = eligible.includes(viewerId);
    }
    const myChoice = myChoices.get(v.id) ?? null;
    voteViews.push({
      id: v.id,
      status: v.status,
      reason: v.reason,
      targetResponse: v.targetResponse,
      target: labels.get(v.targetUserId) ?? null,
      openedBy: v.openedByUserId ? labels.get(v.openedByUserId) ?? null : null,
      openedByMe: v.openedByUserId === viewerId,
      isAboutMe: v.targetUserId === viewerId,
      yes,
      no,
      eligible: eligibleCount,
      quorum: removalQuorum(eligibleCount, community?.minParticipationPct),
      myChoice,
      canVote,
      closesAt: v.closesAt,
      decidedAt: v.decidedAt,
      createdAt: v.createdAt,
    });
  }

  const now = Date.now();
  return {
    votes: voteViews,
    removals: removals.map((r) => ({
      id: r.id,
      user: labels.get(r.userId) ?? null,
      removedBy: r.removedByUserId ? labels.get(r.removedByUserId) ?? null : null,
      byVote: r.voteId != null,
      reason: r.reason,
      createdAt: r.createdAt,
      rejoinAfter: r.rejoinAfter,
      lifted: r.liftedAt != null,
      blocking: r.liftedAt == null && r.rejoinAfter.getTime() > now,
    })),
  };
}
