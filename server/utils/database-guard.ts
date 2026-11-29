/**
 * Rules the application relies on the database to enforce, and that exist
 * only in the migrations — shared/schema.ts does not declare them, so a
 * database created with `drizzle-kit push` silently lacks them.
 *
 * The first one is the reason this file exists: without
 * proposal_votes_token_unique the same anonymous voting token can be cast
 * more than once, and nothing else stops it (server/routers/proposals.ts
 * relies on the unique violation). A server must not take votes on a
 * database that does not have it.
 *
 * Build the database with `npm run db:migrate`, which applies every file in
 * migrations/ and creates all of these.
 */
import { sql } from 'drizzle-orm';
import { db } from '../db';

export const REQUIRED_UNIQUE_INDEXES: readonly string[] = [
  'proposal_votes_token_unique',             // one ballot per anonymous token
  'communities_is_general_unique',           // at most one General community
  'communities_username_unique',             // community handles, case-insensitive
  'community_join_requests_one_pending',     // one pending join request per member
  'removal_vote_one_open',                   // one open removal vote per member
  'proposal_media_featured_unique',          // one featured item per kind
  'proposal_option_suggestions_label_uniq',  // no duplicate ballot options
  'proposal_option_suggestions_nominee_uniq',// no duplicate candidacies
  'sortition_attendance_member_unique',      // one attendance row per jury member
  'newsletter_subscribers_email_unique',     // one subscription per address
  'users_username_lower_unique',             // member handles, case-insensitive
  'users_email_lower_unique',                // one account per address, case-insensitive
];

/** The required indexes this database does not have. */
export async function missingDatabaseRules(): Promise<string[]> {
  const result = await db.execute(sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
  const present = new Set((result.rows as Array<{ indexname: string }>).map((r) => r.indexname));
  return REQUIRED_UNIQUE_INDEXES.filter((name) => !present.has(name));
}

/**
 * Refuse to start in production on a database that lacks any of them; say
 * so loudly everywhere else.
 */
export async function assertDatabaseRules(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const missing = await missingDatabaseRules();
  if (missing.length === 0) return;
  const message =
    `[database] ${missing.length} required unique index(es) are missing: ${missing.join(', ')}. `
    + 'This database was not built from the migrations. Run `npm run db:migrate`.';
  if (env.NODE_ENV === 'production') throw new Error(message);
  console.error(message);
}
