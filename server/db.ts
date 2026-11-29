import pg from 'pg';
import type { Pool as PgPool } from 'pg';
const { Pool } = pg;
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from "@shared/schema";

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

/**
 * Pool limits, all overridable from the environment.
 *
 * The node-postgres defaults are 10 connections, wait forever for a free
 * one, and never time a query out — so one slow query under load turns into
 * every request hanging. A request now fails after 10s without a connection,
 * and the database cancels any statement that runs longer than 30s.
 *
 * With several server instances, DB_POOL_MAX × instances (plus the vote
 * pool) must stay under PostgreSQL's max_connections, or sit behind PgBouncer.
 */
const intEnv = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};
export const poolOptions = {
  max: intEnv('DB_POOL_MAX', 10),
  idleTimeoutMillis: intEnv('DB_IDLE_TIMEOUT_MS', 30_000),
  connectionTimeoutMillis: intEnv('DB_CONNECT_TIMEOUT_MS', 10_000),
  statement_timeout: intEnv('DB_STATEMENT_TIMEOUT_MS', 30_000),
  options: '-c TimeZone=UTC',
};

export const pool = new Pool({ connectionString: process.env.DATABASE_URL, ...poolOptions });
// An idle client that errors (server restart, network drop) must not crash
// the process: pg emits it on the pool, and an unhandled 'error' event throws.
pool.on('error', (err) => console.error('[db] idle client error:', err.message));
// Every connection runs in UTC, so `NOW()` writes UTC wallclock into our
// `timestamp` (no-TZ) columns and the driver's "treat bare wallclocks as UTC"
// read produces the correct Date. Without it, a server in Europe/Stockholm
// shifted every stored createdAt by two hours. It is a start-up option of the
// connection (see poolOptions.options) rather than a query sent on connect:
// that query raced the first real one on the same client, which node-postgres
// warns about and will refuse in its next major version.
export const db = drizzle(pool, { schema });

// ─── Vote-path connection (B3: DB-grant enforcement) ────────────────────────
//
// The anonymous vote path runs under a dedicated DB role (mazi_vote) that
// physically cannot read identity tables. Separation enforced by PostgreSQL,
// not code convention. See docs/compliance/COMPLIANCE_STATUS.md §B3.
//
// VOTE_DATABASE_URL should use the mazi_vote role:
//   postgresql://mazi_vote@db:5432/mazi
//
// Falls back to the main pool if not configured (backward compat for
// deployments that haven't applied the grants yet).

let votePool: PgPool | null = null;
let configuredVoteDb: typeof db | null = null;

if (process.env.VOTE_DATABASE_URL) {
  votePool = new Pool({ connectionString: process.env.VOTE_DATABASE_URL, ...poolOptions, max: intEnv('VOTE_DB_POOL_MAX', 5) });
  votePool.on('error', (err) => console.error('[db] idle vote client error:', err.message));
  configuredVoteDb = drizzle(votePool, { schema });
}

export const votePoolConn = votePool ?? pool;
export const voteDb = configuredVoteDb ?? db;
