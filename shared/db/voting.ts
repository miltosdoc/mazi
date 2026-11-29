import { boolean, customType, index, integer, jsonb, numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { proposals } from "./proposals";
import { users } from "./users";

// ─── Proposal Final Ratification Votes (Επικυρωτική Ψηφοφορία) ────
// Append-only ledger of ratification votes cast during the `voting` phase.
// Each row links to its predecessor via prev_hash, forming a per-proposal
// SHA-256 hash chain. A user changing their vote inserts a NEW row and the
// previous row's superseded_by_id is set to the new row's id. Reads that
// want "the user's current vote" must filter superseded_by_id IS NULL.
export const proposalVotes = pgTable("proposal_votes", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  // Nullable for two distinct reasons:
  //   (a) Art. 17 crypto-shred (erased_at set): see migration 0017 and
  //       docs/compliance/INTERNAL_POLICIES.md §2.4.
  //   (b) voting_mode='anonymous': vote_token is set instead of user_id.
  //       The (user → choice) link is absent from the schema by design.
  //       See migration 0021 and docs/compliance/04_ANONYMOUS_VOTING_DESIGN.md.
  userId: integer("user_id").references(() => users.id),
  voteToken: text("vote_token"),                        // anonymous-mode only
  votingMode: text("voting_mode").notNull().default("pseudonymous"), // 'pseudonymous' | 'anonymous'
  choice: text("choice").notNull(),                     // 'yes' | 'no' | 'abstain'
  weight: numeric("weight").notNull().default("1"),
  castAt: timestamp("cast_at").notNull(),
  prevHash: text("prev_hash").notNull(),
  rowHash: text("row_hash").notNull(),
  supersededById: integer("superseded_by_id"),
  erasedAt: timestamp("erased_at"),
}, (table) => ({
  proposalChainIdx: uniqueIndex('proposal_votes_proposal_id_idx').on(table.proposalId, table.id),
}));

// Anonymous-voting key store. One RSA keypair per proposal that runs in
// voting_mode='anonymous'. The private exponent d is AES-256-GCM encrypted
// at rest using a key derived (HKDF-SHA256) from the server-only
// SIGNING_MASTER_KEY env var, with the proposal id as the HKDF info field.
export const blindSigKeys = pgTable("blind_sig_keys", {
  proposalId: integer("proposal_id")
    .primaryKey()
    .references(() => proposals.id, { onDelete: "cascade" }),
  publicN: text("public_n").notNull(),
  publicE: text("public_e").notNull(),
  secretDCiphertext: text("secret_d_ciphertext").notNull(),
  secretDIv: text("secret_d_iv").notNull(),
  secretDTag: text("secret_d_tag").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Issuance ledger — proves one-blind-sig-per-(member, proposal) without
// recording the token itself. Operator sees "user X participated in
// proposal Y." Operator does NOT learn the unblinded token or the choice.
export const blindSigIssuance = pgTable("blind_sig_issuance", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  issuedAt: timestamp("issued_at").notNull().defaultNow(),
}, (table) => ({
  unique: uniqueIndex('blind_sig_issuance_unique').on(table.proposalId, table.userId),
}));

export const voteChainAnchors = pgTable("vote_chain_anchors", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  phase: text("phase").notNull(),                       // 'open' | 'final'
  headHash: text("head_hash").notNull(),
  total: integer("total").notNull(),
  verifyOk: boolean("verify_ok").notNull(),
  capturedAt: timestamp("captured_at").notNull(),
  prevAnchorHash: text("prev_anchor_hash").notNull(),
  anchorHash: text("anchor_hash").notNull(),
  record: text("record").notNull(),                     // the exact published line
  remote: text("remote").notNull(),                     // e.g. github:owner/repo@branch
  remoteCommit: text("remote_commit"),
  remoteUrl: text("remote_url"),
  anchoredAt: timestamp("anchored_at").notNull().defaultNow(),
  // OpenTimestamps: the anchor hash committed to a Bitcoin block. GitHub
  // proves we published; Bitcoin proves nobody, us included, can move it.
  otsStatus: text("ots_status"),                        // 'pending' | 'complete' | 'failed' | null
  otsProof: customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' })("ots_proof"),
  otsStampedAt: timestamp("ots_stamped_at"),
  otsUpgradedAt: timestamp("ots_upgraded_at"),
  otsBitcoinHeight: integer("ots_bitcoin_height"),
  otsAttempts: integer("ots_attempts").notNull().default(0),
  otsLastError: text("ots_last_error"),
  otsRemoteUrl: text("ots_remote_url"),
}, (table) => ({
  headUnique: uniqueIndex('vote_chain_anchors_head_unique').on(table.proposalId, table.phase, table.headHash),
  proposalIdx: index('vote_chain_anchors_proposal_idx').on(table.proposalId, table.id),
}));

// ─── ElectionGuard verifiable voting (@mazi/voting backend) ───────────────
// Used only when VOTING_BACKEND=electionguard. One election per proposal,
// created lazily when the voting phase opens or the first ballot is cast.
//
// dev_guardian_secrets holds the trustee secret key shares SERVER-SIDE. That
// is a development-only compromise: with the shares on the server the host
// can decrypt, so this backend does NOT yet deliver vote privacy. Real
// privacy needs client-side encryption (SDK Phase 6) and trustees that hold
// their own shares off-server. The column name is deliberately loud.
export const egElections = pgTable("eg_elections", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  threshold: integer("threshold").notNull(),
  guardianCount: integer("guardian_count").notNull(),
  jointPublicKey: text("joint_public_key").notNull(),
  guardianCommitments: jsonb("guardian_commitments").notNull(),
  devGuardianSecrets: jsonb("dev_guardian_secrets").notNull(),
  status: text("status").notNull().default("open"), // 'open' | 'closed'
  createdAt: timestamp("created_at").notNull().defaultNow(),
  closedAt: timestamp("closed_at"),
}, (table) => ({
  egElectionProposalUnique: uniqueIndex('eg_elections_proposal_id_unique').on(table.proposalId),
}));

// One encrypted ballot per cast. Re-voting inserts a new row and sets the
// previous row's superseded_by_id; the tally uses only non-superseded rows.
export const egBallots = pgTable("eg_ballots", {
  id: serial("id").primaryKey(),
  electionId: integer("election_id").notNull().references(() => egElections.id, { onDelete: "cascade" }),
  // Nullable for Art. 17 crypto-shred (see migration 0017 + proposalVotes).
  userId: integer("user_id").references(() => users.id),
  erasedAt: timestamp("erased_at"),
  ciphertextBallot: jsonb("ciphertext_ballot").notNull(),
  castAt: timestamp("cast_at").notNull().defaultNow(),
  supersededById: integer("superseded_by_id"),
});

// The published election record + decrypted tally, written once at close.
export const egElectionRecords = pgTable("eg_election_records", {
  id: serial("id").primaryKey(),
  electionId: integer("election_id").notNull().references(() => egElections.id, { onDelete: "cascade" }),
  record: jsonb("record").notNull(),
  tally: jsonb("tally").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  egRecordElectionUnique: uniqueIndex('eg_election_records_election_id_unique').on(table.electionId),
}));

export const proposalVotesRelations = relations(proposalVotes, ({ one }) => ({
  proposal: one(proposals, {
    fields: [proposalVotes.proposalId],
    references: [proposals.id],
  }),
  user: one(users, {
    fields: [proposalVotes.userId],
    references: [users.id],
  }),
}));

export const insertProposalVoteSchema = createInsertSchema(proposalVotes).omit({ id: true, castAt: true, prevHash: true, rowHash: true, supersededById: true });

export type BlindSigKey = typeof blindSigKeys.$inferSelect;

export type VoteChainAnchor = typeof voteChainAnchors.$inferSelect;

export type InsertBlindSigKey = typeof blindSigKeys.$inferInsert;

export type BlindSigIssuance = typeof blindSigIssuance.$inferSelect;

export type InsertBlindSigIssuance = typeof blindSigIssuance.$inferInsert;

export type ProposalVote = typeof proposalVotes.$inferSelect;

export type InsertProposalVote = z.infer<typeof insertProposalVoteSchema>;
