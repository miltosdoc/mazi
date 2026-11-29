import { boolean, index, integer, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { communities } from "./communities";
import { sortitionBodies } from "./sortition";
import { users } from "./users";

// ─── LiveKit Conference Rooms ───────────────────────────────────────────────
// Two flavours, gated by `kind`:
//   • 'community'  — open to every member of `communityId`; only admins can
//                    schedule/close. `sortitionBodyId` is null.
//   • 'sortition'  — restricted to members of `sortitionBodyId`. Auto-closed
//                    when the body's status flips to completed. `communityId`
//                    is the body's parent community (for listing/filtering).
//
// The Node app issues join tokens against the configured LiveKit SFU
// (LIVEKIT_URL/API_KEY/API_SECRET). The SFU itself runs as a sidecar.
// Recordings are off by default; flipping `recordingEnabled` tells the
// frontend to expose the record-toggle UI and the server to authorise
// the egress action. Storage path for any produced recording lives in
// `recordingPath` (relative to MAZI_MEDIA_DIR).
export const livekitRooms = pgTable("livekit_rooms", {
  id: serial("id").primaryKey(),
  roomName: text("room_name").notNull().unique(),       // LiveKit room identifier
  kind: text("kind").notNull(),                          // 'community' | 'sortition'
  title: text("title").notNull(),
  // Free text: agenda, dial-in notes, links. Stored and rendered as PLAIN
  // TEXT — the client linkifies URLs into anchors itself and never injects
  // HTML, since any community member can write this.
  description: text("description"),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  sortitionBodyId: integer("sortition_body_id").references(() => sortitionBodies.id, { onDelete: "cascade" }),
  createdById: integer("created_by_id").notNull().references(() => users.id),
  scheduledAt: timestamp("scheduled_at"),
  status: text("status").notNull().default("active"),    // 'scheduled' | 'active' | 'closed'
  recordingEnabled: boolean("recording_enabled").notNull().default(false),
  recordingPath: text("recording_path"),
  // Set when the "starts soon" reminder fan-out has gone out, so the sweep
  // is idempotent. Cleared whenever the organiser moves the meeting, which
  // is what makes the new time get its own reminder.
  reminderSentAt: timestamp("reminder_sent_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  closedAt: timestamp("closed_at"),
}, (table) => ({
  livekitCommunityIdx: index('livekit_rooms_community_idx').on(table.communityId, table.status),
  livekitSortitionUnique: uniqueIndex('livekit_rooms_sortition_unique').on(table.sortitionBodyId),
}));

// ─── LiveKit participation log ──────────────────────────────────────────────
// One row per (room, user) join. We insert at token-issue time (since
// that's the last server-side touchpoint before the browser opens the
// wss) and update left_at via a navigator.sendBeacon when the LiveKit
// React provider fires onDisconnected. If the beacon never lands —
// laptop closed, network dropped, tab killed — left_at stays NULL and
// the "recent calls" UI falls back to the room's closed_at for
// duration accounting. A user can join the same room multiple times,
// each producing its own row, which is the honest record.
export const livekitParticipations = pgTable("livekit_participations", {
  id: serial("id").primaryKey(),
  roomId: integer("room_id").notNull().references(() => livekitRooms.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  joinedAt: timestamp("joined_at").notNull().defaultNow(),
  leftAt: timestamp("left_at"),
}, (table) => ({
  livekitPartRoomIdx: index('livekit_participations_room_idx').on(table.roomId),
  livekitPartUserIdx: index('livekit_participations_user_idx').on(table.userId),
}));

export const insertLivekitRoomSchema = createInsertSchema(livekitRooms).omit({ id: true, createdAt: true, closedAt: true });

export type LivekitRoom = typeof livekitRooms.$inferSelect;

export type LivekitParticipation = typeof livekitParticipations.$inferSelect;

export type InsertLivekitRoom = z.infer<typeof insertLivekitRoomSchema>;
