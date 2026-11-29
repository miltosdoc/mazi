import { z } from "zod";

// Extended vote schema for ranking polls with JSON answerValue
export const rankingVoteSchema = z.object({
  pollId: z.number(),
  userId: z.number(),
  orderedOptionIds: z.array(z.number()),
  optionId: z.number().optional(), // Still needed for database compatibility
  comment: z.string().optional(),
});

// Classic ballots use yes/no/abstain; option ballots (deliberation track
// with counter-proposal alternatives) use ids like 'final', 'counter_12',
// 'status_quo'; an article-by-article statute ballot carries one letter per
// article (shared/article-ballot.ts), hence the room. The route validates
// against the proposal's actual ballot — this schema only enforces shape.
export const BALLOT_CHOICE_MAX_LENGTH = 256;

export const proposalVoteChoiceSchema = z.string().min(1).max(BALLOT_CHOICE_MAX_LENGTH).regex(/^[a-z0-9_]+$/);

export const CLASSIC_BALLOT_CHOICES = ['yes', 'no', 'abstain'] as const;

export interface BallotOption { id: string; label: string }

/** The valid choice ids for a proposal, from its ballotOptions or the classic trio. */
export function validBallotChoices(proposal: { ballotOptions?: unknown }): string[] {
  const opts = proposal.ballotOptions;
  if (Array.isArray(opts) && opts.length > 0) {
    return (opts as BallotOption[]).map(o => o.id);
  }
  return [...CLASSIC_BALLOT_CHOICES];
}

export const castProposalVoteSchema = z.object({
  choice: proposalVoteChoiceSchema,
});

/**
 * What counts as an acceptable password, in one place.
 *
 * Registration and password reset must agree — a reset that accepted weaker
 * passwords than registration would be a way around the policy rather than a
 * way back into an account. Tightening the rule here tightens both.
 */
export const passwordPolicySchema = z
  .string()
  .min(8, { message: "Ο κωδικός πρέπει να έχει τουλάχιστον 8 χαρακτήρες" });

export const loginUserSchema = z.object({
  // Accepts a username or an email address — see the LocalStrategy in
  // server/auth.ts for why reset-by-email requires login-by-email.
  username: z.string().min(1, { message: "Συμπληρώστε όνομα χρήστη ή email" }),
  password: z.string().min(1, { message: "Ο κωδικός είναι υποχρεωτικός" }),
  returnTo: z.string().optional(), // Add returnTo field for redirection after authentication
  deviceFingerprint: z.string().optional(),
});

export type RankingVote = z.infer<typeof rankingVoteSchema>;

export type LoginUser = z.infer<typeof loginUserSchema>;

export type ProposalMediaKind = 'podcast' | 'video';

export type CommunityMediaKind = 'podcast' | 'video' | 'document';

export type LivekitRoomKind = 'community' | 'sortition';

export type LivekitRoomStatus = 'scheduled' | 'active' | 'closed';

export type ProposalVoteChoice = z.infer<typeof proposalVoteChoiceSchema>;

// Interface for ranking poll results
export interface RankingStats {
  totalPoints: number;
  firstPlaceVotes: number;
  averageRank: string;
  rankDistribution: Record<number, number>;
}

// Interface for poll results with optional ranking stats
export interface PollResult {
  pollId: number;
  optionId: number;
  optionText: string;
  voteCount: number;
  percentage: number;
  isRanking?: boolean;
  rankingStats?: RankingStats;
}
