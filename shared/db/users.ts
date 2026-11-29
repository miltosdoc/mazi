import { boolean, index, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { proposalAmendments } from "./amendments";
import { passwordPolicySchema } from "./common";
import { communityMembers } from "./communities";
import { debateArguments } from "./debate";
import { comments, polls, votes } from "./legacy-polls";
import { adminActions } from "./platform";
import { proposalSupport, proposals } from "./proposals";
import { sortitionMembers } from "./sortition";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  password: text("password"), // Made optional for social logins
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  providerId: text("provider_id"), // ID from the provider (Google, etc.)
  provider: text("provider"), // 'google', 'facebook', 'twitter'
  profilePicture: text("profile_picture"), // URL to profile picture

  // Admin role
  isAdmin: boolean("is_admin").notNull().default(false),

  // Device fingerprinting and IP tracking
  deviceFingerprint: text("device_fingerprint"),
  registrationIp: text("registration_ip"),
  lastLoginIp: text("last_login_ip"),
  accountFlags: jsonb("account_flags"),
  accountStatus: text("account_status").default("active"),

  // Gov.gr Identity Verification
  govgrVerified: boolean("govgr_verified").default(false),
  govgrVerifiedAt: timestamp("govgr_verified_at"),
  govgrVoterHash: text("govgr_voter_hash"), // SHA256(AFM + SALT) — one-person key
  govgrDocCodeHash: text("govgr_doc_code_hash"), // SHA256(doc code + SALT) — anti-replay
  // Verified demographics extracted from the Responsible Declaration. By
  // data-minimisation, identifiers (ID-card number, parents) are NOT stored.
  govgrFirstName: text("govgr_first_name"),
  govgrLastName: text("govgr_last_name"),
  govgrMunicipality: text("govgr_municipality"),
  govgrPostcode: text("govgr_postcode"),

  // GDPR consent gate. Default TRUE — any new row (OAuth, manual insert)
  // is locked out of Art. 9 routes until the member accepts the canonical
  // privacy text. /api/register sets this FALSE explicitly after recording
  // consent. /api/user/consent/accept clears it for OAuth users at first
  // login. See migration 0016 + the requireConsent middleware.
  requiresConsent: boolean("requires_consent").notNull().default(true),

  // Interface and email language. The consent row's locale is a legal
  // artefact — which text they were shown — not a standing preference;
  // this is the preference.
  locale: text("locale").notNull().default("el"),

  // Colour theme: one of shared/theme.ts ACCENT_THEMES. Navy is what the
  // platform always looked like, so the default changes nothing.
  theme: text("theme").notNull().default("navy"),

  // NULL = the address was never proved. Nothing is gated on it: locking
  // out every member who registered before verification existed would be a
  // worse failure than an unconfirmed address.
  emailVerifiedAt: timestamp("email_verified_at"),

  // When the member last changed their public handle. NULL = never, which is
  // true of every account that predates the rename route (migration 0050).
  usernameChangedAt: timestamp("username_changed_at"),
});

// Append-only consent audit log (GDPR Art. 7 + Art. 9(2)(a)).
// One row per acceptance; withdrawal sets `withdrawnAt` in place — the
// acceptance row itself is never deleted, since the historical fact
// "they did agree at time T" remains true even after withdrawal.
export const userConsents = pgTable("user_consents", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  consentVersion: text("consent_version").notNull(),
  consentTextHash: text("consent_text_hash").notNull(),
  locale: text("locale").notNull(),
  acceptedAt: timestamp("accepted_at").notNull().defaultNow(),
  withdrawnAt: timestamp("withdrawn_at"),
});

// Admin action audit log (INTERNAL_POLICIES §1.2). The control that lets
// us answer "who touched what, when, why" for every admin-initiated
// action that hits a privileged endpoint. DB-direct joins by a human
// with psql are out of scope — those rely on the hosting layer.
export const adminAuditLog = pgTable("admin_audit_log", {
  id: serial("id").primaryKey(),
  adminId: integer("admin_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  targetUserId: integer("target_user_id").references(() => users.id, { onDelete: "set null" }),
  targetResource: text("target_resource"),
  details: jsonb("details"),
  requestId: text("request_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// GDPR Art. 17 — pending right-to-be-forgotten requests. Manual admin
// processing per the brief (≤1000-member scale). Resolving the
// hash-chain-vs-erasure tension is documented in INTERNAL_POLICIES.md.
export const erasureRequests = pgTable("erasure_requests", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  reason: text("reason"),
  requestedAt: timestamp("requested_at").notNull().defaultNow(),
  processedAt: timestamp("processed_at"),
  processedBy: integer("processed_by").references(() => users.id, { onDelete: "set null" }),
  notes: text("notes"),
});

// Account activity tracking
export const accountActivity = pgTable("account_activity", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  deviceFingerprint: text("device_fingerprint"),
  ipAddress: text("ip_address"),
  action: text("action").notNull(),
  userAgent: text("user_agent"),
  timestamp: timestamp("timestamp").notNull().defaultNow(),
});

// ─── Job Queue ──────────────────────────────────────────────────────────────

// ─── Password reset ─────────────────────────────────────────────────────────
// Two ways in, one table. `issuedById` NULL means the member asked for the
// link themselves through "forgot my password" and it was mailed to them
// (30-minute expiry); a user id means an admin minted it and delivered it
// out of band (24 hours), which is still the route for someone who has lost
// access to their address. Only the SHA-256 of the token is stored — a
// database reader cannot replay a link, same rule as the panel tokens and
// claim codes.
export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  issuedById: integer("issued_by_id").references(() => users.id),
  requestedIp: text("requested_ip"),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  passwordResetUserIdx: index('password_reset_tokens_user_idx').on(table.userId),
  passwordResetExpiresIdx: index('password_reset_tokens_expires_idx').on(table.expiresAt),
}));

// Proof that a member controls the address on their account.
//
// Same construction as the reset tokens: only the SHA-256 is stored. `email`
// pins the link to one specific address, so changing the address before
// clicking retires the link rather than verifying the new one.
export const emailVerificationTokens = pgTable("email_verification_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  email: text("email").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  emailVerifyUserIdx: index('email_verification_tokens_user_idx').on(table.userId),
  emailVerifyExpiresIdx: index('email_verification_tokens_expires_idx').on(table.expiresAt),
}));

// Rate-limit counters for self-service reset. Addresses are HMACed with a key
// derived from SIGNING_MASTER_KEY — the response is identical whether or not
// an account exists, so this table would otherwise accumulate every address
// anyone ever typed into the form, most of them belonging to nobody here.
export const passwordResetRequests = pgTable("password_reset_requests", {
  id: serial("id").primaryKey(),
  emailHmac: text("email_hmac").notNull(),
  ipHmac: text("ip_hmac"),
  requestedAt: timestamp("requested_at").notNull().defaultNow(),
}, (table) => ({
  resetReqEmailIdx: index('password_reset_requests_email_idx').on(table.emailHmac, table.requestedAt),
  resetReqIpIdx: index('password_reset_requests_ip_idx').on(table.ipHmac, table.requestedAt),
}));

// Relations
export const usersRelations = relations(users, ({ many }) => ({
  polls: many(polls),
  votes: many(votes),
  comments: many(comments),
  accountActivity: many(accountActivity),
  communityMemberships: many(communityMembers),
  proposals: many(proposals),
  proposalAmendments: many(proposalAmendments),
  debateArguments: many(debateArguments),
  proposalSupport: many(proposalSupport),
  sortitionMemberships: many(sortitionMembers),
  adminActions: many(adminActions),
}));

export const accountActivityRelations = relations(accountActivity, ({ one }) => ({
  user: one(users, {
    fields: [accountActivity.userId],
    references: [users.id],
  }),
}));

// Insert Schemas
export const insertUserSchema = createInsertSchema(users).omit({ id: true });

export const insertAccountActivitySchema = createInsertSchema(accountActivity).omit({ id: true, timestamp: true });

// Extended schemas with validations
export const registerUserSchema = insertUserSchema.extend({
  password: passwordPolicySchema,
  email: z.string().email({ message: "Εισάγετε έγκυρη διεύθυνση email" }),
  name: z.string().min(2, { message: "Το όνομα πρέπει να έχει τουλάχιστον 2 χαρακτήρες" }),
  returnTo: z.string().optional(), // Add returnTo field for redirection after authentication
  deviceFingerprint: z.string().optional(),
  // The interface language they registered in, so the first email we send
  // them — the address confirmation — is already in their language.
  locale: z.enum(['el', 'en']).optional(),
  // GDPR Art. 9(2)(a) — explicit consent for processing political opinions.
  // Server validates the version matches the current canonical text.
  consent: z.object({
    version: z.string(),
    locale: z.enum(['el', 'en']),
  }).optional(),
});

// Types
export type InsertUser = z.infer<typeof insertUserSchema>;

export type InsertAccountActivity = z.infer<typeof insertAccountActivitySchema>;

export type RegisterUser = z.infer<typeof registerUserSchema>;

export type User = typeof users.$inferSelect;

export type UserConsent = typeof userConsents.$inferSelect;

export type InsertUserConsent = typeof userConsents.$inferInsert;

export type ErasureRequest = typeof erasureRequests.$inferSelect;

export type InsertErasureRequest = typeof erasureRequests.$inferInsert;

export type SelectAccountActivity = typeof accountActivity.$inferSelect;

export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;

export type EmailVerificationToken = typeof emailVerificationTokens.$inferSelect;

// Safe user type without sensitive auth/internal fields.
export type SafeUser = Pick<
  User,
  | 'id'
  | 'username'
  | 'name'
  | 'email'
  | 'profilePicture'
  | 'isAdmin'
  | 'accountStatus'
  | 'requiresConsent'
  | 'govgrVerified'
  | 'govgrVerifiedAt'
  | 'govgrFirstName'
  | 'govgrLastName'
  | 'govgrMunicipality'
  | 'govgrPostcode'
  | 'locale'
  | 'theme'
  | 'emailVerifiedAt'
  | 'usernameChangedAt'
>;
