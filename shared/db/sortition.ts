import { boolean, integer, numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { communities } from "./communities";
import { proposals } from "./proposals";
import { users } from "./users";

// ─── Sortition Notifications ──────────────────────────────────────

export const sortitionNotifications = pgTable("sortition_notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // 'sortition_assigned' | 'sortition_deadline' | 'sortition_reminder' | 'proposal_advanced' | 'amendment_ready' | 'vote_started'
  title: text("title").notNull(),
  message: text("message"),
  sortitionBodyId: integer("sortition_body_id").references(() => sortitionBodies.id, { onDelete: "cascade" }),
  proposalId: integer("proposal_id").references(() => proposals.id, { onDelete: "cascade" }),
  communityId: integer("community_id").references(() => communities.id, { onDelete: "cascade" }),
  read: boolean("read").notNull().default(false),
  actionUrl: text("action_url"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  readAt: timestamp("read_at"),
});

// ─── Sortition Bodies (Κληρωτά Σώματα) ────────────────────────────

export const sortitionBodies = pgTable("sortition_bodies", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id),
  purpose: text("purpose").notNull(), // 'validity_check' | 'scoring' | 'conflict_resolution' | 'vote_promotion'
  proposalId: integer("proposal_id").references(() => proposals.id), // NULL if not tied to specific proposal

  size: integer("size").notNull(),           // target number of members
  responseHours: integer("response_hours").default(72),

  status: text("status").default("selecting"), // 'selecting' | 'active' | 'completed' | 'timeout'

  selectedAt: timestamp("selected_at"),
  completedAt: timestamp("completed_at"),

  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const sortitionMembers = pgTable("sortition_members", {
  id: serial("id").primaryKey(),
  bodyId: integer("body_id").notNull().references(() => sortitionBodies.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id),
  responded: boolean("responded").default(false),
  score: numeric("score"),                    // individual score (0-10 or 0-100)
  feedback: text("feedback"),                  // optional written justification for the score
  scoredAt: timestamp("scored_at"),
}, (table) => ({
  sortitionMemberUnique: uniqueIndex('sortition_member_unique').on(table.bodyId, table.userId),
}));

export const sortitionBodiesRelations = relations(sortitionBodies, ({ one, many }) => ({
  community: one(communities, {
    fields: [sortitionBodies.communityId],
    references: [communities.id],
  }),
  proposal: one(proposals, {
    fields: [sortitionBodies.proposalId],
    references: [proposals.id],
  }),
  members: many(sortitionMembers),
}));

export const sortitionMembersRelations = relations(sortitionMembers, ({ one }) => ({
  body: one(sortitionBodies, {
    fields: [sortitionMembers.bodyId],
    references: [sortitionBodies.id],
  }),
  user: one(users, {
    fields: [sortitionMembers.userId],
    references: [users.id],
  }),
}));

export const sortitionNotificationsRelations = relations(sortitionNotifications, ({ one }) => ({
  user: one(users, {
    fields: [sortitionNotifications.userId],
    references: [users.id],
  }),
  body: one(sortitionBodies, {
    fields: [sortitionNotifications.sortitionBodyId],
    references: [sortitionBodies.id],
  }),
  proposal: one(proposals, {
    fields: [sortitionNotifications.proposalId],
    references: [proposals.id],
  }),
  community: one(communities, {
    fields: [sortitionNotifications.communityId],
    references: [communities.id],
  }),
}));

export const insertSortitionBodySchema = createInsertSchema(sortitionBodies).omit({ id: true, createdAt: true });

export const insertSortitionMemberSchema = createInsertSchema(sortitionMembers).omit({ id: true });

export type SortitionBody = typeof sortitionBodies.$inferSelect;

export type SortitionMember = typeof sortitionMembers.$inferSelect;

export type SortitionNotification = typeof sortitionNotifications.$inferSelect;

export type InsertSortitionBody = z.infer<typeof insertSortitionBodySchema>;

export type InsertSortitionMember = z.infer<typeof insertSortitionMemberSchema>;

// ─── Sortition Attendance ──────────────────────────────────────────────────
export const sortitionAttendance = pgTable(
  "sortition_attendance",
  {
    id: serial("id").primaryKey(),
    bodyId: integer("body_id").notNull().references(() => sortitionBodies.id, { onDelete: "cascade" }),
    memberId: integer("member_id").notNull(),
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull(), // 'invited' | 'accepted' | 'declined' | 'no-show' | 'completed'
    invitedAt: timestamp("invited_at").notNull(),
    respondedAt: timestamp("responded_at"),
    completedAt: timestamp("completed_at"),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
);

export type SortitionAttendance = InferSelectModel<typeof sortitionAttendance>;

export type InsertSortitionAttendance = InferInsertModel<typeof sortitionAttendance>;
