import { boolean, index, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./users";

// ─── Web Push Subscriptions ─────────────────────────────────────────────────
// One row per (user, browser instance). The browser produces (endpoint,
// p256dh, auth) at subscribe-time via the Push API; we send notifications
// by POST-ing an encrypted payload to that endpoint via the web-push lib.
// Endpoint is unique because the same browser keeps the same endpoint for
// its lifetime (until the user clears site data).
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),                      // bookkeeping for the user
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at"),
}, (table) => ({
  pushSubsUserIdx: index('push_subscriptions_user_idx').on(table.userId),
}));

// ─── In-app notification preferences ─────────────────────────────────────────
// Read and written with raw SQL in server/utils/notifications.ts. The table
// has existed since migration 0003b but was never declared here, so a
// database built from this file alone did not have it.
export const notificationPreferences = pgTable("notification_preferences", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  sortitionAssigned: boolean("sortition_assigned").notNull().default(true),
  sortitionReminder: boolean("sortition_reminder").notNull().default(true),
  sortitionDeadline: boolean("sortition_deadline").notNull().default(true),
  proposalAdvanced: boolean("proposal_advanced").notNull().default(true),
  amendmentReady: boolean("amendment_ready").notNull().default(true),
  voteStarted: boolean("vote_started").notNull().default(true),
  reminderHoursBefore: integer("reminder_hours_before").notNull().default(24),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─── Optional-email preferences ─────────────────────────────────────────────
// Categories live in a jsonb map, not a column each: the in-app preferences
// of 0003b took the column-per-type route and every notification type added
// since shipped with no preference, because adding one meant a migration
// nobody wrote. The catalogue is shared/email-categories.ts.
export const emailNotificationPrefs = pgTable("email_notification_prefs", {
  userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  masterEnabled: boolean("master_enabled").notNull().default(true),
  categories: jsonb("categories").notNull().default({}),
  // Opaque subject for the signed unsubscribe link — carries no user id and
  // no address, so a link in an inbox cannot be read back into an identity.
  unsubscribeId: text("unsubscribe_id").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Idempotency ledger. The row is claimed before the SMTP call, so a retried
// job or two overlapping fan-outs cannot mail the same member twice.
export const emailDeliveries = pgTable("email_deliveries", {
  id: serial("id").primaryKey(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  template: text("template").notNull(),
  status: text("status").notNull().default("queued"), // queued | sent | failed | suppressed
  error: text("error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  sentAt: timestamp("sent_at"),
}, (table) => ({
  emailDeliveriesCreatedIdx: index('email_deliveries_created_idx').on(table.createdAt),
  emailDeliveriesUserIdx: index('email_deliveries_user_idx').on(table.userId),
}));

export type PushSubscription = typeof pushSubscriptions.$inferSelect;

export type EmailNotificationPrefs = typeof emailNotificationPrefs.$inferSelect;

export type EmailDelivery = typeof emailDeliveries.$inferSelect;
