import { boolean, index, integer, numeric, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { communities } from "./communities";
import { proposals } from "./proposals";
import { users } from "./users";

// ─── Proposal Media (Podcasts & Video Teasers per πρόταση) ──────────────────
// User-uploaded audio (MP3) and video (MP4) content tied to a proposal.
// The platform generates a script from the proposal text + top arguments;
// the user takes that script to NotebookLM (or similar) externally to
// produce media, then uploads the result here. The proposal author
// curates: any community member can submit, but the author can feature,
// hide, or delete. Published audio/video also appear in visibility-filtered
// activity feeds; featuring chooses the proposal's public share preview.
export const proposalMedia = pgTable("proposal_media", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  uploaderId: integer("uploader_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),                          // 'podcast' | 'video'
  title: text("title"),                                   // user-provided post name
  filePath: text("file_path").notNull(),                 // relative to MAZI_MEDIA_DIR
  thumbPath: text("thumb_path"),                          // null for podcasts; jpg poster for videos
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  durationS: numeric("duration_s"),                       // ffprobe-derived; null if probe failed
  status: text("status").notNull().default("published"), // 'published' | 'hidden'
  isFeatured: boolean("is_featured").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  proposalMediaProposalIdx: index('proposal_media_proposal_idx').on(table.proposalId),
  proposalMediaFeedIdx: index('proposal_media_feed_idx').on(table.status, table.createdAt),
}));

// ─── Community Media (Βιβλιοθήκη κοινότητας) ────────────────────────────────
// Media posted INSIDE a community — audio, video, documents — independently
// of proposals. Published audio/video also appear in activity feeds, gated
// by the community's contentVisibility; documents stay in the library.
// Founder/admins can pin items to the top of the library ("start here"
// material). Kind reuses the proposal-media vocabulary so the upload
// validation pipeline (media-rules.ts) is shared.
export const communityMedia = pgTable("community_media", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  uploaderId: integer("uploader_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),                          // 'podcast' | 'video' | 'document'
  title: text("title").notNull(),
  description: text("description"),
  filePath: text("file_path").notNull(),                 // relative to MAZI_MEDIA_DIR
  thumbPath: text("thumb_path"),                          // jpg poster for videos
  mimeType: text("mime_type"),
  sizeBytes: integer("size_bytes"),
  durationS: numeric("duration_s"),                       // ffprobe-derived; null if probe failed
  status: text("status").notNull().default("published"), // 'published' | 'hidden'
  pinned: boolean("pinned").notNull().default(false),
  pinnedAt: timestamp("pinned_at"),
  pinnedBy: integer("pinned_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  communityMediaLibraryIdx: index('community_media_library_idx').on(table.communityId, table.pinned, table.createdAt),
}));

export const insertProposalMediaSchema = createInsertSchema(proposalMedia).omit({ id: true, createdAt: true });

export const insertCommunityMediaSchema = createInsertSchema(communityMedia).omit({ id: true, createdAt: true });

export type ProposalMedia = typeof proposalMedia.$inferSelect;

export type CommunityMedia = typeof communityMedia.$inferSelect;

export type InsertCommunityMedia = z.infer<typeof insertCommunityMediaSchema>;

export type InsertProposalMedia = z.infer<typeof insertProposalMediaSchema>;
