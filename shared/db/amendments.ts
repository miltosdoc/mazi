import { boolean, index, integer, numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { proposals } from "./proposals";
import { users } from "./users";

// ─── Amendments (Αντιπροτάσεις & Βελτιώσεις) ──────────────────────

export const proposalAmendments = pgTable("proposal_amendments", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  authorId: integer("author_id").notNull().references(() => users.id),

  type: text("type").notNull(), // 'improvement' (βελτίωση) | 'counter_proposal' (αντιπρόταση)

  // Set when this amendment targets a counter-proposal instead of the main
  // text. One level only: the parent must be a counter_proposal and children
  // cannot themselves be counter_proposals.
  parentAmendmentId: integer("parent_amendment_id").references((): any => proposalAmendments.id, { onDelete: "cascade" }),

  // Content
  text: text("text").notNull(),

  // Which article of a statute this amendment changes: the article's number
  // as written ('5', '5Α'), 'preamble', or 'new' for an added article — see
  // shared/statute-articles.ts. null on any other text, and on amendments
  // filed before statutes were amended article by article (migration 0058).
  articleRef: text("article_ref"),

  // AI-restyled version of a counter_proposal, rewritten to match the final
  // proposal's structure/style so it can stand on the ballot as a complete
  // alternative (migration 0033). null until the final_review merge runs.
  restyledText: text("restyled_text"),

  // Author review (Κρίση συγγραφέα)
  authorDecision: text("author_decision"), // 'accepted' | 'rejected' | null (not yet reviewed)
  authorReason: text("author_reason"),     // Author's justification for rejection

  // Community signal (Κρίση κοινότητας — votes on rejected amendments)
  rejectionUpvotes: integer("rejection_upvotes").default(0),  // ⬆️ disagree with rejection
  rejectionDownvotes: integer("rejection_downvotes").default(0), // ⬇️ agree with rejection

  // Status (legacy field, kept for backward compatibility)
  status: text("status").default("pending"), // 'pending' | 'accepted' | 'rejected' | 'under_review'
  authorVeto: boolean("author_veto").default(false), // original author vetoed this amendment

  // LLM validation
  llmScore: numeric("llm_score"),

  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─── Amendment Rejection Votes (Κρίση κοινότητας) ─────────────────

export const amendmentRejectionVotes = pgTable("amendment_rejection_votes", {
  id: serial("id").primaryKey(),
  amendmentId: integer("amendment_id").notNull().references(() => proposalAmendments.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id),
  vote: integer("vote").notNull(), // +1 (disagree with rejection) or -1 (agree with rejection)
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  amendmentVoteUnique: uniqueIndex('amendment_vote_unique').on(table.amendmentId, table.userId),
}));

// ─── Amendment Comments (Σχόλια επί τροπολογίας) ──────────────────
// Discussion attached to one amendment rather than to the proposal as a
// whole. The proposal-wide debate threads sat in their own tab and drew a
// fraction of the traffic amendments did, because a remark about a specific
// proposed change had nowhere to live next to the change itself. Flat by
// design: replies-to-replies belong in the debate tab, a comment here is a
// remark about this one amendment.

export const amendmentComments = pgTable("amendment_comments", {
  id: serial("id").primaryKey(),
  amendmentId: integer("amendment_id").notNull().references(() => proposalAmendments.id, { onDelete: "cascade" }),
  authorId: integer("author_id").notNull().references(() => users.id),
  content: text("content").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // The panel loads every comment for a proposal's amendments at once.
  amendmentCommentByAmendment: index('amendment_comment_by_amendment').on(table.amendmentId, table.createdAt),
}));

export const proposalAmendmentsRelations = relations(proposalAmendments, ({ one }) => ({
  proposal: one(proposals, {
    fields: [proposalAmendments.proposalId],
    references: [proposals.id],
  }),
  author: one(users, {
    fields: [proposalAmendments.authorId],
    references: [users.id],
  }),
}));

export const insertProposalAmendmentSchema = createInsertSchema(proposalAmendments).omit({ id: true, createdAt: true });

export type ProposalAmendment = typeof proposalAmendments.$inferSelect;

export type AmendmentComment = typeof amendmentComments.$inferSelect;

export type InsertProposalAmendment = z.infer<typeof insertProposalAmendmentSchema>;
