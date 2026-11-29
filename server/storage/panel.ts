/**
 * Panel Repository
 *
 * The anonymous side of the polling panel: panelists (known only by the hash
 * of a token), their demographic profile and their module assignment.
 *
 * Everything here runs on the vote connection: a database role that cannot
 * read identity tables when VOTE_DATABASE_URL is set. A panelist row never
 * sits next to a user id.
 */

import { voteDb } from '../db';
import { panelists, panelProfiles, moduleAssignments, type Panelist, type PanelProfile } from '../../shared/schema';
import { and, eq } from 'drizzle-orm';
import { isUniqueViolation } from '../utils/db-errors';

type ProfileFields = Pick<
  typeof panelProfiles.$inferInsert,
  'ageBand' | 'gender' | 'region' | 'education' | 'urbanity' | 'pastVote2023' | 'benchmarks'
>;

const refreshDue = () => new Date(Date.now() + 365 * 86_400_000);

export class PanelRepository {
  /**
   * Register a panelist with their profile, together: a panelist with no
   * profile cannot be weighted and would have to be thrown away. Null when
   * the token is already registered (the unique index on its hash decides,
   * so two requests with the same token cannot both succeed).
   */
  async register(tokenHash: string, sourceChannel: string, profile: ProfileFields): Promise<Panelist | null> {
    try {
      return await voteDb.transaction(async (tx) => {
        const [panelist] = await tx.insert(panelists).values({ tokenHash, sourceChannel }).returning();
        await tx.insert(panelProfiles).values({ panelistId: panelist.id, ...profile, refreshDueAt: refreshDue() });
        return panelist;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async findActiveByTokenHash(tokenHash: string): Promise<Panelist | null> {
    const [row] = await voteDb.select().from(panelists)
      .where(and(eq(panelists.tokenHash, tokenHash), eq(panelists.status, 'active'))).limit(1);
    return row ?? null;
  }

  async touch(panelistId: number): Promise<void> {
    await voteDb.update(panelists).set({ lastActiveAt: new Date() }).where(eq(panelists.id, panelistId));
  }

  async getProfile(panelistId: number): Promise<PanelProfile | null> {
    const [row] = await voteDb.select().from(panelProfiles).where(eq(panelProfiles.panelistId, panelistId)).limit(1);
    return row ?? null;
  }

  /** Replace the whole profile and restart its yearly refresh clock. */
  async replaceProfile(panelistId: number, profile: ProfileFields): Promise<void> {
    await voteDb.update(panelProfiles)
      .set({ ...profile, updatedAt: new Date(), refreshDueAt: refreshDue() })
      .where(eq(panelProfiles.panelistId, panelistId));
  }

  // ── which platform questions a panelist carries ────────────────────────

  async getModuleAssignment(panelistId: number, poolVersion: number): Promise<number[] | undefined> {
    const [row] = await voteDb.select().from(moduleAssignments)
      .where(and(eq(moduleAssignments.panelistId, panelistId), eq(moduleAssignments.poolVersion, poolVersion)))
      .limit(1);
    return row ? (row.itemIds as number[]) : undefined;
  }

  /** Store a panelist's subset, replacing an earlier (empty) one. */
  async saveModuleAssignment(panelistId: number, poolVersion: number, itemIds: number[]): Promise<void> {
    await voteDb.insert(moduleAssignments)
      .values({ panelistId, poolVersion, itemIds })
      .onConflictDoUpdate({
        target: [moduleAssignments.panelistId, moduleAssignments.poolVersion],
        set: { itemIds },
      });
  }
}
