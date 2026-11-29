import { boolean, integer, jsonb, numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { proposalAmendments } from "./amendments";
import type { ProposalAmendment } from "./amendments";
import { communities } from "./communities";
import type { Community } from "./communities";
import { debateArguments, debateThreads } from "./debate";
import type { DebateArgument } from "./debate";
import { sortitionBodies } from "./sortition";
import { users } from "./users";
import type { SafeUser } from "./users";

// ─── Proposals (Προβουλεύματα) ────────────────────────────────────

export const proposals = pgTable("proposals", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id),
  authorId: integer("author_id").notNull().references(() => users.id),

  // Core content (Προβούλευμα = question + solution)
  question: text("question").notNull(),       // Το Ερώτημα
  solution: text("solution").notNull(),       // Η Απάντηση/Λύση
  finalText: text("final_text"),              // Τελικό κείμενο από κληρωτό σώμα (null until synthesis)

  // State machine
  status: text("status").notNull().default("draft"),
  // Canonical lifecycle lives in shared/proposal-lifecycle.ts:
  // draft → review → author_review → community_signal → sortition_synthesis → voting → decided
  // plus archived as a terminal non-decision state.

  // LLM validation
  llmScore: numeric("llm_score"),              // 0-100 score from LLM validation
  llmFeedback: text("llm_feedback"),            // Explanation for low scores
  llmValidatedAt: timestamp("llm_validated_at"),
  llmValidationRound: integer("llm_validation_round").default(1), // for appeals

  // Sortition scoring
  sortitionAvgScore: numeric("sortition_avg_score"), // weighted avg from sortition body
  sortitionRank: integer("sortition_rank"),       // rank among proposals in same cycle

  // Voting privacy mode (migration 0021). Default 'anonymous' so every new
  // proposal gets malicious-operator unlinkability. 'pseudonymous' is opt-in
  // for transparent ratification votes where the creator explicitly wants
  // public attribution.
  votingMode: text("voting_mode").notNull().default("anonymous"), // 'anonymous' | 'pseudonymous'

  // Metadata
  category: text("category"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),

  // Phase deadline — set when entering author_review, community_signal,
  // final_review, or voting. null means no deadline configured (unlimited).
  phaseDeadline: timestamp("phase_deadline"),

  // ── Two-track flow (migration 0033) ──
  // 'deliberation': short flow — amendments phase, AI-merged final text with
  // author acceptance, counter-proposals on the ballot as alternatives.
  // 'vote': straight to a yes/no/abstain vote with an author-chosen duration.
  track: text("track").notNull().default("deliberation"),
  // What is being voted on (migration 0054) — see shared/proposal-kinds.ts.
  // 'decision' | 'statute' | 'election' | 'poll'. Only a poll is non-binding.
  kind: text("kind").notNull().default("decision"),
  // Author-chosen voting duration (hours) — overrides the community's
  // votingHours when this proposal enters voting. null = community default.
  // Clamped to the community's votingMin/MaxHours at transition time.
  votingDurationHours: integer("voting_duration_hours"),
  // Author-chosen deliberation duration (hours) — overrides the community's
  // communitySignalHours. null = community default. Clamped to the
  // community's deliberationMin/MaxHours at transition time.
  deliberationDurationHours: integer("deliberation_duration_hours"),
  // Option ballot for deliberation-track final votes: array of
  // { id: 'final' | 'counter_<amendmentId>' | 'status_quo', label: string }.
  // null = classic yes/no/abstain ballot (all legacy proposals).
  ballotOptions: jsonb("ballot_options"),
  // A statute voted article by article (migration 0059): the question on
  // the whole, one per article, versions where co-drafting produced a
  // counter-proposal — see shared/article-ballot.ts. Frozen when the vote
  // opens; null for every other ballot.
  articleBallot: jsonb("article_ballot"),
  // Winning option id once decided (option ballots only).
  winningOption: text("winning_option"),

  // Live final text (migration 0034): the author's standing AI-refine
  // instruction, re-applied on every live re-merge, and the moment the
  // author explicitly accepted the current text (informational signal —
  // silence still advances at the deadline).
  authorRefineInstruction: text("author_refine_instruction"),
  authorAcceptedFinalAt: timestamp("author_accepted_final_at"),
  // Catalogue key for the card picture — see shared/thumbnails.ts.
  thumbnailKey: text("thumbnail_key"),
});

// ─── Collected options (migration 0056) ──────────────────────────
// Co-drafting for an election or a poll: members put candidates or answers
// forward before the ballot opens. At the end of the phase the active rows,
// in the order they came, become proposals.ballotOptions and the list locks.
// See server/utils/option-collection.ts.
export const proposalOptionSuggestions = pgTable("proposal_option_suggestions", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  // Set when a member stood themselves, so they alone (with the author) can
  // withdraw it and cannot stand twice.
  nomineeUserId: integer("nominee_user_id").references(() => users.id, { onDelete: "set null" }),
  label: text("label").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  removedAt: timestamp("removed_at"),
  removedBy: integer("removed_by").references(() => users.id, { onDelete: "set null" }),
});

// ─── LLM Validation Results (Αξιολογήσεις LLM) ────────────────────
// Persists the structured output of `validateProposal` so the score, the
// freeform feedback, the per-criterion breakdown, and the routing category
// (return / sortition / auto_approve) survive across requests. The
// `proposals.llmScore` / `llmFeedback` columns keep the latest scalar values
// for fast list rendering; the full history (one row per validation round)
// lives here.

export const validationResults = pgTable("validation_results", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  score: integer("score").notNull(),                    // 0-100
  feedback: text("feedback"),                            // Λεκτικό σχόλιο LLM
  details: jsonb("details"),                             // { clarity, structure, civic } — older rows: { structure, specificity, feasibility, completeness, clarity }
  category: text("category").notNull(),                  // 'return' | 'sortition' | 'auto_approve'
  validatedAt: timestamp("validated_at").notNull().defaultNow(),
});

// ─── Proposal Support (Συγκέντρωση Υποστήριξης) ───────────────────

export const proposalSupport = pgTable("proposal_support", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id),
  type: text("type").notNull(), // 'support' | 'oppose'
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  proposalSupportUnique: uniqueIndex('proposal_support_unique').on(table.proposalId, table.userId, table.type),
}));

// External anchoring of the vote hash chain. The chain is only tamper-evident
// if someone OUTSIDE the server knows what the head hash was at a given time;
// otherwise the operator can rewrite the whole chain and recompute every hash.
// Each row records one publication of a proposal's head hash to an external
// repository, and binds the previous row (prev_anchor_hash → anchor_hash) so
// the anchor sequence is itself a chain. See docs/VOTE_CHAIN_ANCHORING.md.
// AI-written constitution articles, one per passed proposal and language
// (migration 0053). A cache: regenerated when source_hash no longer matches
// the adopted text. The adopted text itself stays authoritative.
export const constitutionArticles = pgTable("constitution_articles", {
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  lang: text("lang").notNull(),                 // 'el' | 'en'
  sourceHash: text("source_hash").notNull(),
  normative: boolean("normative").notNull(),    // false = poll/test/call for ideas, not a rule
  title: text("title").notNull(),
  body: text("body").notNull(),
  model: text("model"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  pk: uniqueIndex("constitution_articles_pkey").on(table.proposalId, table.lang),
}));

export const proposalsRelations = relations(proposals, ({ one, many }) => ({
  community: one(communities, {
    fields: [proposals.communityId],
    references: [communities.id],
  }),
  author: one(users, {
    fields: [proposals.authorId],
    references: [users.id],
  }),
  amendments: many(proposalAmendments),
  debateArguments: many(debateArguments),
  debateThreads: many(debateThreads),
  support: many(proposalSupport),
  sortitionBodies: many(sortitionBodies),
  validationResults: many(validationResults),
}));

export const validationResultsRelations = relations(validationResults, ({ one }) => ({
  proposal: one(proposals, {
    fields: [validationResults.proposalId],
    references: [proposals.id],
  }),
}));

export const proposalSupportRelations = relations(proposalSupport, ({ one }) => ({
  proposal: one(proposals, {
    fields: [proposalSupport.proposalId],
    references: [proposals.id],
  }),
  user: one(users, {
    fields: [proposalSupport.userId],
    references: [users.id],
  }),
}));

export const insertProposalSchema = createInsertSchema(proposals).omit({ id: true, createdAt: true, updatedAt: true });

export const insertValidationResultSchema = createInsertSchema(validationResults).omit({ id: true, validatedAt: true });

export const insertProposalSupportSchema = createInsertSchema(proposalSupport).omit({ id: true, createdAt: true });

export type Proposal = typeof proposals.$inferSelect;

export type ValidationResult = typeof validationResults.$inferSelect;

export type ProposalSupport = typeof proposalSupport.$inferSelect;

export type InsertProposal = z.infer<typeof insertProposalSchema>;

export type InsertValidationResult = z.infer<typeof insertValidationResultSchema>;

export type InsertProposalSupport = z.infer<typeof insertProposalSupportSchema>;

export type ProposalDetail = Proposal & {
  author: SafeUser;
  community: Community;
  amendments: ProposalAmendment[];
  debateArguments: DebateArgument[];
  supportCount: number;
  opposeCount: number;
};
