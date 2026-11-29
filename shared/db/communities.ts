import { boolean, index, integer, jsonb, numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { livekitRooms } from "./conferences";
import { adminActions } from "./platform";
import { proposals } from "./proposals";
import { sortitionBodies } from "./sortition";
import { users } from "./users";
import type { SafeUser } from "./users";

// ─── Communities (Κοινότητες) ──────────────────────────────────────

export const communities = pgTable("communities", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  type: text("type").notNull().default("autonomous"), // 'autonomous' | 'managed'
  // Διαχειριστές για managed κοινότητες· κενός πίνακας για autonomous.
  adminIds: jsonb("admin_ids").default("[]"),
  // Σημαία για τη μοναδική «Γενική» κοινότητα όπου εγγράφεται κάθε νέος χρήστης.
  isGeneral: boolean("is_general").default(false),
  governanceModel: text("governance_model").default("no_admin"), // 'no_admin' | 'admin_team' | 'hybrid'
  creatorId: integer("creator_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),

  // Deliberation parameters (per-community config)
  maxConcurrentVotes: integer("max_concurrent_votes").default(-1), // -1 = unlimited
  minParticipationPct: numeric("min_participation_pct").default("0"),
  // Superseded by decisionMajority (migration 0055), which took its value.
  // Kept so old rows keep their meaning; nothing reads it for new results.
  votePassThreshold: numeric("vote_pass_threshold").default("0.5"),
  sortitionSize: integer("sortition_size").default(20),
  sortitionMode: text("sortition_mode").default("absolute"), // 'absolute' | 'percentage'
  sortitionResponseHours: integer("sortition_response_hours").default(72),
  // Who synthesizes the final text after deliberation: 'ai' (default) or
  // 'sortition' (a drawn jury, with AI as automatic fallback when the jury
  // cannot form or does not respond).
  synthesisMode: text("synthesis_mode").default("ai"), // 'ai' | 'sortition'

  // Amendment parameters (per-community config)
  amendmentThreshold: numeric("amendment_threshold").default("0.5"), // upvote ratio to flag rejected amendments
  // Popularity ratio (0..1) above which the AI merge will include an
  // amendment the author did NOT explicitly accept. 1 = author-only, which
  // makes an inattentive author a single point of failure: everything the
  // community deliberated is dropped and the vote opens on untouched text.
  // The default lets clear community support carry an amendment on its own.
  amendmentInclusionThreshold: numeric("amendment_inclusion_threshold").default("0.6"),
  maxAmendmentsPerProposal: integer("max_amendments_per_proposal").default(-1), // -1 = unlimited

  // Merge tracking (self-reference — defined without FK to avoid circular init)
  mergedInto: integer("merged_into"),

  // Verification settings
  requireGovgrVerification: boolean("require_govgr_verification").default(false),

  // Phase time limits (hours). 0 = unlimited (no auto-advance)
  authorReviewHours: integer("author_review_hours").default(72),
  communitySignalHours: integer("community_signal_hours").default(48),
  votingHours: integer("voting_hours").default(168),
  // Grace window between the deliberation deadline and the ballot opening:
  // the merged text is ready and the author can still judge amendments.
  // Silence accepts the merged text, so this is short by design.
  finalReviewHours: integer("final_review_hours").default(24),

  // Bounds on the durations a proposal author may choose for their own
  // proposal. The community owns the range; the author picks inside it. The
  // clock is a governance lever — an unbounded author could run a two-hour
  // deliberation nobody sees, or park a proposal for six months.
  deliberationMinHours: integer("deliberation_min_hours").default(24),
  deliberationMaxHours: integer("deliberation_max_hours").default(336),
  votingMinHours: integer("voting_min_hours").default(24),
  votingMaxHours: integer("voting_max_hours").default(720),

  // The terms for each kind of vote (migration 0055) — read them through
  // voteRulesFor() in shared/proposal-kinds.ts, never column by column. A
  // decision uses votingMin/MaxHours, decisionMajority and
  // minParticipationPct above; the other kinds have their own columns.
  // Quorums are percentages (0–100); majorities are named rules.
  decisionMajority: text("decision_majority").notNull().default("simple"),
  statuteEnabled: boolean("statute_enabled").notNull().default(true),
  statuteMinHours: integer("statute_min_hours").notNull().default(72),
  statuteMaxHours: integer("statute_max_hours").notNull().default(720),
  statuteMajority: text("statute_majority").notNull().default("two_thirds"),
  statuteMinParticipationPct: numeric("statute_min_participation_pct").notNull().default("0"),
  electionEnabled: boolean("election_enabled").notNull().default(true),
  electionMinHours: integer("election_min_hours").notNull().default(48),
  electionMaxHours: integer("election_max_hours").notNull().default(336),
  electionMinParticipationPct: numeric("election_min_participation_pct").notNull().default("0"),
  // May an election open a candidacy phase / a poll an answers phase first.
  electionNominationsEnabled: boolean("election_nominations_enabled").notNull().default(true),
  pollEnabled: boolean("poll_enabled").notNull().default(true),
  pollMinHours: integer("poll_min_hours").notNull().default(24),
  pollMaxHours: integer("poll_max_hours").notNull().default(336),
  pollSuggestionsEnabled: boolean("poll_suggestions_enabled").notNull().default(true),
  // What the community's constitution gathers from its votes (migration
  // 0059) — see CONSTITUTION_SCOPES in shared/community-settings.ts.
  constitutionScope: text("constitution_scope").notNull().default("all"),

  // Democracy score (computed, shows how democratic the community governance is)
  democracyScore: numeric("democracy_score"),

  // Apply-to-join policy: 'open' adds members directly, 'approval' creates a
  // pending community_join_requests row, 'invite_only' rejects unsolicited
  // applications outright — the only way in is a community_invites token.
  // Who may submit a proposal: all_members | admins | founder (migration 0049).
  // Only the submission is gated — forum, deliberation, amendments and voting
  // stay open to every member whatever this says.
  proposalPolicy: text("proposal_policy").notNull().default("all_members"),
  joinPolicy: text("join_policy").notNull().default("open"),

  // Visibility toggles ('public' | 'members'). The community row itself
  // (name, description, member count, founder/admins) is always public;
  // these gate the member roster and the content (proposals, debates,
  // votes, attached media/docs) respectively.
  memberListVisibility: text("member_list_visibility").notNull().default("public"),
  contentVisibility: text("content_visibility").notNull().default("public"),

  // ── Public identity (MAZI 2026 design) ──────────────────────────────────
  // The community card and header show a face, not just a name. All nullable:
  // the 18 communities that predate this have none, and the card falls back
  // rather than inventing one.
  username: text("username"),                 // the @handle; unique when set
  coverPath: text("cover_path"),               // 2:1 banner, relative to MAZI_MEDIA_DIR
  avatarPath: text("avatar_path"),             // 1:1 mark, same convention
  tagline: text("tagline"),                    // the line under the banner
  // One of the browse filters: koinonia | perivallon | politiki | politismos
  // | oikonomia | allilengyi | ygeia. Text with a CHECK rather than an enum,
  // because the list is a design decision and Postgres enums do not shrink.
  category: text("category"),
  region: text("region"),
  language: text("language").notNull().default("el"),
  website: text("website"),
  // Catalogue key (`<pattern>-<palette>`, see shared/thumbnails.ts), not a
  // file path. Null means nobody chose: the card derives one from the id, so
  // the slot is never blank and never reshuffles.
  thumbnailKey: text("thumbnail_key"),
});

export const communityMembers = pgTable("community_members", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").default("member"), // 'member' | 'admin' | 'founder'
  joinedAt: timestamp("joined_at").notNull().defaultNow(),
  // Set when this member pinned the community to the top of their own lists.
  pinnedAt: timestamp("pinned_at"),
}, (table) => ({
  communityMemberUnique: uniqueIndex('community_member_unique').on(table.communityId, table.userId),
}));

export const communityJoinRequests = pgTable("community_join_requests", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  message: text("message"),
  status: text("status").notNull().default("pending"), // 'pending' | 'approved' | 'rejected'
  createdAt: timestamp("created_at").notNull().defaultNow(),
  decidedAt: timestamp("decided_at"),
  decidedByUserId: integer("decided_by_user_id").references(() => users.id, { onDelete: "set null" }),
});

// Invitations into a community. Two shapes share one table:
//   • targeted — invitedUserId set, maxUses 1. Only that user can redeem it,
//     and they get a notification pointing at the token link.
//   • link — invitedUserId null. Anyone holding the token can redeem it until
//     it expires or maxUses is reached (-1 = unlimited).
// An invite is redeemable while status = 'pending', expiresAt is in the future
// (or null), and useCount is below maxUses. Redeeming increments useCount and
// flips status to 'accepted' once exhausted; 'revoked' kills it early.
export const communityInvites = pgTable("community_invites", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  invitedUserId: integer("invited_user_id").references(() => users.id, { onDelete: "cascade" }),
  createdByUserId: integer("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  role: text("role").notNull().default("member"), // role granted on redemption: 'member' | 'admin'
  maxUses: integer("max_uses").notNull().default(1), // -1 = unlimited
  useCount: integer("use_count").notNull().default(0),
  message: text("message"),
  status: text("status").notNull().default("pending"), // 'pending' | 'accepted' | 'revoked'
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  acceptedAt: timestamp("accepted_at"), // most recent redemption
});

// Liquid settings votes for autonomous communities. Each member can cast one
// vote per (community, settingKey); the community setting tracks the
// plurality winner. choiceValue is text — booleans serialise to 'true'/'false',
// numbers/decimals to their string form, enums to the enum literal.
export const communitySettingVotes = pgTable("community_setting_votes", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  settingKey: text("setting_key").notNull(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  choiceValue: text("choice_value").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  communitySettingVoteUnique: uniqueIndex('community_setting_votes_unique_idx').on(table.communityId, table.settingKey, table.userId),
}));

// ─── Member removal (migration 0064) ──────────────────────────────
// Rules live in shared/member-removal.ts. A managed community's admins
// remove directly; an autonomous community votes (⅔ of votes cast).
// A removal blocks rejoining until rejoinAfter unless an admin lifts it.

export const communityRemovalVotes = pgTable("community_removal_votes", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  targetUserId: integer("target_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  openedByUserId: integer("opened_by_user_id").references(() => users.id, { onDelete: "set null" }),
  reason: text("reason").notNull(),
  targetResponse: text("target_response"),
  status: text("status").notNull().default("open"), // 'open' | 'passed' | 'rejected' | 'cancelled'
  // Frozen at decision time so the log stays readable after people leave.
  yesCount: integer("yes_count").notNull().default(0),
  noCount: integer("no_count").notNull().default(0),
  eligibleCount: integer("eligible_count").notNull().default(0),
  closesAt: timestamp("closes_at").notNull(),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const communityRemovalBallots = pgTable("community_removal_ballots", {
  id: serial("id").primaryKey(),
  voteId: integer("vote_id").notNull().references(() => communityRemovalVotes.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  choice: text("choice").notNull(), // 'yes' | 'no'
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  removalBallotUnique: uniqueIndex('removal_ballot_unique').on(table.voteId, table.userId),
}));

export const communityRemovals = pgTable("community_removals", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  removedByUserId: integer("removed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  voteId: integer("vote_id").references(() => communityRemovalVotes.id, { onDelete: "set null" }),
  reason: text("reason").notNull(),
  rejoinAfter: timestamp("rejoin_after").notNull(),
  liftedAt: timestamp("lifted_at"),
  liftedByUserId: integer("lifted_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type CommunityRemovalVote = typeof communityRemovalVotes.$inferSelect;

export type CommunityRemoval = typeof communityRemovals.$inferSelect;

// ─── Discord bridge (migration 0065) ──────────────────────────────
// A community's Discord channel webhook. Separate from `communities`
// because that row is served publicly and the webhook URL is a secret.
// See server/utils/discord.ts.

export const communityDiscord = pgTable("community_discord", {
  communityId: integer("community_id").primaryKey().references(() => communities.id, { onDelete: "cascade" }),
  webhookUrl: text("webhook_url").notNull(),
  channelId: text("channel_id"),
  guildId: text("guild_id"),
  webhookName: text("webhook_name"),
  // Post even though the community's content is members-only: the admin
  // confirmed the Discord channel is limited to the community's members.
  allowPrivate: boolean("allow_private").notNull().default(false),
  setByUserId: integer("set_by_user_id").references(() => users.id, { onDelete: "set null" }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// One row per announcement already posted, so nothing posts twice.
export const discordPosts = pgTable("discord_posts", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  subjectId: integer("subject_id").notNull(),
  postedAt: timestamp("posted_at").notNull().defaultNow(),
}, (table) => ({
  discordPostsOnce: uniqueIndex('discord_posts_once').on(table.communityId, table.event, table.subjectId),
}));

// ─── Deliberation Relations ─────────────────────────────────────────────────────

export const communitiesRelations = relations(communities, ({ one, many }) => ({
  creator: one(users, {
    fields: [communities.creatorId],
    references: [users.id],
  }),
  members: many(communityMembers),
  proposals: many(proposals),
  sortitionBodies: many(sortitionBodies),
  adminActions: many(adminActions),
}));

export const communityMembersRelations = relations(communityMembers, ({ one }) => ({
  community: one(communities, {
    fields: [communityMembers.communityId],
    references: [communities.id],
  }),
  user: one(users, {
    fields: [communityMembers.userId],
    references: [users.id],
  }),
}));

// Deliberation Insert Schemas
export const insertCommunitySchema = createInsertSchema(communities).omit({ id: true, createdAt: true });

export const insertCommunityMemberSchema = createInsertSchema(communityMembers).omit({ id: true, joinedAt: true });

export const insertCommunityJoinRequestSchema = createInsertSchema(communityJoinRequests).omit({ id: true, createdAt: true, decidedAt: true, decidedByUserId: true, status: true });

// Deliberation Types
export type Community = typeof communities.$inferSelect;

export type CommunityMember = typeof communityMembers.$inferSelect;

export type CommunityJoinRequest = typeof communityJoinRequests.$inferSelect;

export type CommunityInvite = typeof communityInvites.$inferSelect;

export type CommunitySettingVote = typeof communitySettingVotes.$inferSelect;

// Deliberation Insert Types
export type InsertCommunity = z.infer<typeof insertCommunitySchema>;

export type InsertCommunityMember = z.infer<typeof insertCommunityMemberSchema>;

export type InsertCommunityJoinRequest = z.infer<typeof insertCommunityJoinRequestSchema>;

// Deliberation extended types
export type CommunityWithMembers = Community & {
  members: (CommunityMember & { user: SafeUser })[];
  creator: SafeUser;
  memberCount: number;
};

// ─── Community meetings ─────────────────────────────────────────────────────
// Separate from livekit_rooms on purpose: the room is the plumbing that lives
// as long as the call, the meeting is the announcement that exists weeks before
// and months after. An online meeting points at a room; an in-person one has
// no room at all.
export const communityMeetings = pgTable("community_meetings", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").notNull().references(() => users.id),
  title: text("title").notNull(),
  description: text("description"),
  startsAt: timestamp("starts_at").notNull(),
  endsAt: timestamp("ends_at"),
  location: text("location"),
  isOnline: boolean("is_online").notNull().default(true),
  roomId: integer("room_id").references(() => livekitRooms.id, { onDelete: "set null" }),
  isUrgent: boolean("is_urgent").notNull().default(false), // the red ΕΚΤΑΚΤΗ pill
  cancelledAt: timestamp("cancelled_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  communityMeetingsUpcomingIdx: index('community_meetings_upcoming_idx').on(table.communityId, table.startsAt),
}));

export const meetingRsvps = pgTable("meeting_rsvps", {
  id: serial("id").primaryKey(),
  meetingId: integer("meeting_id").notNull().references(() => communityMeetings.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // The card counts only 'yes', but 'no' has to be expressible so a 'yes' can
  // be taken back.
  status: text("status").notNull().default("yes"), // 'yes' | 'no' | 'maybe'
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  meetingRsvpsUnique: uniqueIndex('meeting_rsvps_unique').on(table.meetingId, table.userId),
}));

// ─── Κατακτήσεις Δημοκρατίας ────────────────────────────────────────────────
// A decision that became a fact, with the number of people behind it and how
// long it took. Not derived from decided proposals: passing a vote is not the
// same as being carried out, so this is a curated row pointing back at the
// proposal it came from.
export const democracyAchievements = pgTable("democracy_achievements", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").references(() => proposals.id, { onDelete: "set null" }),
  communityId: integer("community_id").references(() => communities.id, { onDelete: "set null" }),
  createdBy: integer("created_by").notNull().references(() => users.id),
  title: text("title").notNull(),
  story: text("story"),
  region: text("region"),
  imagePath: text("image_path"),
  participantsCount: integer("participants_count"),
  durationDays: integer("duration_days"),
  // Unpublished until someone approves it; the card shows published only.
  publishedAt: timestamp("published_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  democracyAchievementsPublishedIdx: index('democracy_achievements_published_idx').on(table.publishedAt),
}));

export type CommunityMeeting = InferSelectModel<typeof communityMeetings>;

export type InsertCommunityMeeting = InferInsertModel<typeof communityMeetings>;

export type MeetingRsvp = InferSelectModel<typeof meetingRsvps>;

export type DemocracyAchievement = InferSelectModel<typeof democracyAchievements>;

export type InsertDemocracyAchievement = InferInsertModel<typeof democracyAchievements>;
