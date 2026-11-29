import { integer, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { proposals } from "./proposals";
import { users } from "./users";

// ─── Debate Threads (Διάλογος σε νήματα) ──────────────────────────
// Real-time threaded discussion attached to a proposal during deliberation.
// `parentId` is null for top-level threads and points at another row for
// replies. Active only while the proposal is in a deliberation state — the
// route layer enforces this so historical threads survive once voting opens.

export const debateThreads = pgTable("debate_threads", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  authorId: integer("author_id").notNull().references(() => users.id),
  parentId: integer("parent_id").references((): any => debateThreads.id, { onDelete: "cascade" }), // null = top-level
  content: text("content").notNull(),
  upvotes: integer("upvotes").default(0),
  downvotes: integer("downvotes").default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const debateVotes = pgTable("debate_votes", {
  id: serial("id").primaryKey(),
  threadId: integer("thread_id").notNull().references(() => debateThreads.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id),
  direction: text("direction").notNull(), // 'up' | 'down'
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // Ένας χρήστης μία ψήφος ανά νήμα.
  debateVoteUnique: uniqueIndex('debate_vote_unique').on(table.threadId, table.userId),
}));

// ─── Debate Arguments (Διάλογος) ──────────────────────────────────

export const debateArguments = pgTable("debate_arguments", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  authorId: integer("author_id").notNull().references(() => users.id),

  side: text("side").notNull(),   // 'for' | 'against'
  text: text("text").notNull(),

  // Support mechanism (likes/dislikes from consultation.md)
  supportCount: integer("support_count").default(0),
  oppositionCount: integer("opposition_count").default(0),

  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const debateThreadsRelations = relations(debateThreads, ({ one, many }) => ({
  proposal: one(proposals, {
    fields: [debateThreads.proposalId],
    references: [proposals.id],
  }),
  author: one(users, {
    fields: [debateThreads.authorId],
    references: [users.id],
  }),
  parent: one(debateThreads, {
    fields: [debateThreads.parentId],
    references: [debateThreads.id],
    relationName: 'thread_parent',
  }),
  replies: many(debateThreads, { relationName: 'thread_parent' }),
  votes: many(debateVotes),
}));

export const debateVotesRelations = relations(debateVotes, ({ one }) => ({
  thread: one(debateThreads, {
    fields: [debateVotes.threadId],
    references: [debateThreads.id],
  }),
  user: one(users, {
    fields: [debateVotes.userId],
    references: [users.id],
  }),
}));

export const debateArgumentsRelations = relations(debateArguments, ({ one }) => ({
  proposal: one(proposals, {
    fields: [debateArguments.proposalId],
    references: [proposals.id],
  }),
  author: one(users, {
    fields: [debateArguments.authorId],
    references: [users.id],
  }),
}));

export const insertDebateArgumentSchema = createInsertSchema(debateArguments).omit({ id: true, createdAt: true });

export const insertDebateThreadSchema = createInsertSchema(debateThreads).omit({ id: true, createdAt: true, updatedAt: true, upvotes: true, downvotes: true });

export const insertDebateVoteSchema = createInsertSchema(debateVotes).omit({ id: true, createdAt: true });

export type DebateArgument = typeof debateArguments.$inferSelect;

export type DebateThread = typeof debateThreads.$inferSelect;

export type DebateVote = typeof debateVotes.$inferSelect;

export type InsertDebateArgument = z.infer<typeof insertDebateArgumentSchema>;

export type InsertDebateThread = z.infer<typeof insertDebateThreadSchema>;

export type InsertDebateVote = z.infer<typeof insertDebateVoteSchema>;
