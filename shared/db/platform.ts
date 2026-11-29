import { index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { communities } from "./communities";
import { users } from "./users";

// ─── Admin Action Log ───────────────────────────────────────────────────────

export const adminActions = pgTable("admin_actions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  communityId: integer("community_id").references(() => communities.id),
  actionType: text("action_type").notNull(), // 'delete_comment' | 'ban_user' | 'override_sortition_timeout' | 'manage_membership' | 'moderate_proposal'
  targetId: integer("target_id"),
  details: jsonb("details"),
  timestamp: timestamp("timestamp").notNull().defaultNow(),
});

// ─── Platform Settings (Καθολικές ρυθμίσεις πλατφόρμας) ─────────────────────
// Key/value store for instance-wide defaults that the General community can
// vote to change (sortition body size, validation model, similarity
// threshold, etc.). Values are stored as text — callers parse to the type
// they expect. lastChangedBy/At record who flipped the switch and when, so
// changes have an audit trail without a separate log table.

export const platformSettings = pgTable("platform_settings", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  value: text("value").notNull(),
  description: text("description"),
  lastChangedBy: integer("last_changed_by").references(() => users.id),
  lastChangedAt: timestamp("last_changed_at").defaultNow(),
});

export const jobs = pgTable("jobs", {
  id: text("id").primaryKey(),
  type: text("type").notNull(), // 'structure_proposal' | 'send_notification' | 'create_sortition' | 'recalculate_score' | 'cleanup_expired'
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"), // 'pending' | 'processing' | 'completed' | 'failed'
  priority: text("priority").notNull().default("normal"), // 'low' | 'normal' | 'high'
  result: jsonb("result"),
  error: text("error"),
  retryCount: integer("retry_count").notNull().default(0),
  maxRetries: integer("max_retries").notNull().default(3),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  /** Earliest moment the job may be picked up; pushed forward after each failed attempt. */
  runAfter: timestamp("run_after").notNull().defaultNow(),
});

export const adminActionsRelations = relations(adminActions, ({ one }) => ({
  user: one(users, {
    fields: [adminActions.userId],
    references: [users.id],
  }),
  community: one(communities, {
    fields: [adminActions.communityId],
    references: [communities.id],
  }),
}));

export const insertPlatformSettingSchema = createInsertSchema(platformSettings).omit({ id: true, lastChangedAt: true });

export const insertAdminActionSchema = createInsertSchema(adminActions).omit({ id: true, timestamp: true });

export type PlatformSetting = typeof platformSettings.$inferSelect;

export type AdminAction = typeof adminActions.$inferSelect;

export type InsertPlatformSetting = z.infer<typeof insertPlatformSettingSchema>;

export type InsertAdminAction = z.infer<typeof insertAdminActionSchema>;

// ─── Bookmarks ──────────────────────────────────────────────────────────────
// The save icon sits on every card in the design — communities, proposals,
// surveys, media, forum posts. One polymorphic table rather than five, because
// nothing about the behaviour differs per kind, only the destination. No FK on
// entityId: reads always join the kind's own table, so orphans simply vanish.
export const bookmarks = pgTable("bookmarks", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  entityType: text("entity_type").notNull(), // 'community' | 'proposal' | 'survey' | 'media' | 'post'
  entityId: integer("entity_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  bookmarksUnique: uniqueIndex('bookmarks_unique').on(table.userId, table.entityType, table.entityId),
  bookmarksUserIdx: index('bookmarks_user_idx').on(table.userId, table.createdAt),
}));

// ─── Tags ───────────────────────────────────────────────────────────────────
// The Ετικέτες block on a community page. The slug is the identity so that
// "Θεσσαλονίκη" and "θεσσαλονίκη" cannot become two tags.
export const tags = pgTable("tags", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull(),
  label: text("label").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  tagsSlugUnique: uniqueIndex('tags_slug_unique').on(table.slug),
}));

export const entityTags = pgTable("entity_tags", {
  id: serial("id").primaryKey(),
  tagId: integer("tag_id").notNull().references(() => tags.id, { onDelete: "cascade" }),
  entityType: text("entity_type").notNull(), // 'community' | 'proposal' | 'survey' | 'media'
  entityId: integer("entity_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  entityTagsUnique: uniqueIndex('entity_tags_unique').on(table.tagId, table.entityType, table.entityId),
  entityTagsEntityIdx: index('entity_tags_entity_idx').on(table.entityType, table.entityId),
}));

// ─── Newsletter ─────────────────────────────────────────────────────────────
// The footer sign-up. Deliberately not email_notification_prefs: that speaks to
// a user with an account, this to an address that may belong to nobody.
// confirmedAt is double opt-in — nothing is ever sent before it is set.
export const newsletterSubscribers = pgTable("newsletter_subscribers", {
  id: serial("id").primaryKey(),
  email: text("email").notNull(),
  locale: text("locale").notNull().default("el"),
  // Tied to an account when there is one, so a GDPR erasure takes the
  // subscription with it.
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  confirmToken: text("confirm_token"),
  confirmedAt: timestamp("confirmed_at"),
  unsubscribeToken: text("unsubscribe_token").notNull(),
  unsubscribedAt: timestamp("unsubscribed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  newsletterUnsubscribeTokenUnique: uniqueIndex('newsletter_unsubscribe_token_unique').on(table.unsubscribeToken),
}));

export type Bookmark = InferSelectModel<typeof bookmarks>;

export type InsertBookmark = InferInsertModel<typeof bookmarks>;

export type Tag = InferSelectModel<typeof tags>;

export type EntityTag = InferSelectModel<typeof entityTags>;

export type NewsletterSubscriber = InferSelectModel<typeof newsletterSubscribers>;

// ─── Periodic jobs ────────────────────────────────────────────────────────────
// One row per sweep, holding when it last ran. Several server instances each
// tick their own timer; the atomic claim in server/utils/sweep-claim.ts lets
// exactly one of them run a sweep per interval.
export const scheduledSweeps = pgTable("scheduled_sweeps", {
  name: text("name").primaryKey(),
  lastRunAt: timestamp("last_run_at").notNull().defaultNow(),
});
