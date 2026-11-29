/**
 * Platform Repository
 *
 * Handles platform-wide operations: settings management, member search, and community search.
 */

import { db } from '../db';
import { platformSettings, users, communities, adminActions, adminAuditLog, type PlatformSetting, type User, type Community, type InsertAdminAction } from '../../shared/schema';
import { eq, ilike, desc, or, sql, inArray } from 'drizzle-orm';

export class PlatformRepository {

async getPlatformSettings(): Promise<PlatformSetting[]> {
  return await db.select().from(platformSettings);
}

async updatePlatformSetting(key: string, value: string, userId: number): Promise<PlatformSetting> {
  const [existing] = await db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.key, key));

  if (existing) {
    const [updated] = await db
      .update(platformSettings)
      .set({ value, lastChangedBy: userId, lastChangedAt: new Date() })
      .where(eq(platformSettings.key, key))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(platformSettings)
    .values({ key, value, lastChangedBy: userId })
    .returning();
  return created;
}

async searchMembers(query: string, limit = 10): Promise<User[]> {
  const term = `%${query.toLowerCase()}%`;
  return await db
    .select()
    .from(users)
    .where(or(
      sql`LOWER(${users.name}) LIKE ${term}`,
      sql`LOWER(${users.username}) LIKE ${term}`,
    ))
    .limit(limit);
}

async searchCommunities(query: string, limit = 10): Promise<Community[]> {
  const term = `%${query.toLowerCase()}%`;
  return await db
    .select()
    .from(communities)
    .where(or(
      sql`LOWER(${communities.name}) LIKE ${term}`,
      sql`LOWER(COALESCE(${communities.description}, '')) LIKE ${term}`,
    ))
    .limit(limit);
}

/** One platform setting's value, or null when it was never set. */
async getSetting(key: string): Promise<string | null> {
  const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, key)).limit(1);
  return row?.value ?? null;
}

/** One round trip to the database; throws if it cannot be reached. */
async ping(): Promise<void> {
  await db.execute(sql`SELECT 1`);
}

// ── operator records ─────────────────────────────────────────────────────

/** A community administrator's action, for the log its members can read. */
async recordAdminAction(action: InsertAdminAction): Promise<number> {
  const [record] = await db.insert(adminActions).values(action).returning({ id: adminActions.id });
  return record.id;
}

/** A platform administrator's action, for the operator's audit trail. */
async recordAdminAudit(entry: typeof adminAuditLog.$inferInsert): Promise<void> {
  await db.insert(adminAuditLog).values(entry);
}

// ── coordination between instances ───────────────────────────────────────

/**
 * Claim one run of a periodic job. True for exactly one caller per interval,
 * however many server instances ask: the row is taken by a single
 * conditional upsert, and only the instance whose statement changed it wins.
 */
async claimSweep(name: string, minAgeSeconds: number): Promise<boolean> {
  const result = await db.execute(sql`
    INSERT INTO scheduled_sweeps (name, last_run_at) VALUES (${name}, now())
    ON CONFLICT (name) DO UPDATE SET last_run_at = now()
      WHERE scheduled_sweeps.last_run_at <= now() - make_interval(secs => ${minAgeSeconds})
    RETURNING name
  `);
  return result.rows.length > 0;
}

/** The names of every index in the application's schema. */
async listIndexNames(): Promise<Set<string>> {
  const result = await db.execute(sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
  return new Set((result.rows as Array<{ indexname: string }>).map((r) => r.indexname));
}
}
