/**
 * Job Repository
 *
 * The background queue's table. Every statement that both reads and changes
 * a job's state is a single statement, so several server instances can poll
 * the same table without two of them taking the same job.
 */

import { db } from '../db';
import { jobs } from '../../shared/schema';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

export type StoredJob = typeof jobs.$inferSelect;

/** A job left "processing" this long belonged to an instance that died; it is taken again. */
export const STALE_JOB_MINUTES = 30;

/** Delay before retry n (1-based): 30 s, 2 min, 8 min, capped at an hour. */
export function retryDelaySeconds(attempt: number): number {
  return Math.min(3600, 30 * 4 ** Math.max(0, attempt - 1));
}

export class JobRepository {
  async enqueue(job: { id: string; type: string; payload: unknown; priority: string; maxRetries: number }): Promise<void> {
    await db.insert(jobs).values({
      id: job.id,
      type: job.type,
      payload: job.payload as any,
      priority: job.priority,
      maxRetries: job.maxRetries,
    });
  }

  /** Queue many jobs at once: a notice to a whole community is one statement per 500 members. */
  async enqueueMany(rows: Array<{ id: string; type: string; payload: unknown; priority: string; maxRetries: number }>): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      await db.insert(jobs).values(rows.slice(i, i + 500).map((job) => ({
        id: job.id, type: job.type, payload: job.payload as any, priority: job.priority, maxRetries: job.maxRetries,
      })));
    }
  }

  /**
   * Take the next job that is due: highest priority first, then oldest. The
   * row is selected, locked and marked in one statement; an instance polling
   * at the same moment skips the locked row and takes the next one.
   *
   * A job stuck in "processing" past STALE_JOB_MINUTES is taken again: the
   * instance that held it stopped without finishing it.
   */
  async claimNext(): Promise<StoredJob | null> {
    const result = await db.execute(sql`
      UPDATE jobs
         SET status = 'processing', started_at = now()
       WHERE id = (
         SELECT id FROM jobs
          WHERE (status = 'pending' AND run_after <= now())
             OR (status = 'processing' AND started_at < now() - make_interval(mins => ${STALE_JOB_MINUTES}))
          ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, created_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
       )
      RETURNING id
    `);
    const id = (result.rows[0] as { id: string } | undefined)?.id;
    return id ? this.get(id) : null;
  }

  async complete(id: string, result?: unknown): Promise<void> {
    await db.update(jobs)
      .set({ status: 'completed', completedAt: sql`now()`, result: (result ?? null) as any })
      .where(eq(jobs.id, id));
  }

  /**
   * Record a failed attempt. With retries left the job goes back to pending
   * and becomes due after a delay that grows with each attempt; otherwise it
   * is failed for good. Returns the state it ended in.
   */
  async fail(id: string, error: string, retry = true): Promise<'pending' | 'failed' | null> {
    const job = await this.get(id);
    if (!job) return null;
    if (retry && job.retryCount < job.maxRetries) {
      const attempt = job.retryCount + 1;
      await db.update(jobs)
        .set({
          status: 'pending',
          error,
          retryCount: attempt,
          startedAt: null,
          runAfter: sql`now() + make_interval(secs => ${retryDelaySeconds(attempt)})`,
        })
        .where(eq(jobs.id, id));
      return 'pending';
    }
    await db.update(jobs).set({ status: 'failed', error, completedAt: sql`now()` }).where(eq(jobs.id, id));
    return 'failed';
  }

  async get(id: string): Promise<StoredJob | null> {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
    return job ?? null;
  }

  async listByStatus(status: 'pending' | 'failed'): Promise<StoredJob[]> {
    return db.select().from(jobs).where(eq(jobs.status, status))
      .orderBy(status === 'pending' ? asc(jobs.createdAt) : desc(jobs.createdAt));
  }

  /** Give every failed job a fresh set of attempts. Returns how many. */
  async retryFailed(): Promise<number> {
    const rows = await db.update(jobs)
      .set({ status: 'pending', retryCount: 0, error: null, startedAt: null, completedAt: null, runAfter: sql`now()` })
      .where(eq(jobs.status, 'failed'))
      .returning({ id: jobs.id });
    return rows.length;
  }

  /** Delete finished jobs (completed or failed for good) older than this many days. */
  async deleteFinishedOlderThan(days: number): Promise<number> {
    const rows = await db.delete(jobs)
      .where(and(
        inArray(jobs.status, ['completed', 'failed']),
        sql`coalesce(${jobs.completedAt}, ${jobs.createdAt}) < now() - make_interval(days => ${days})`,
      ))
      .returning({ id: jobs.id });
    return rows.length;
  }

  /** How many jobs are waiting, running and failed: for the readiness report. */
  async counts(): Promise<{ pending: number; processing: number; failed: number }> {
    const rows = await db
      .select({ status: jobs.status, n: sql<number>`cast(count(*) as int)` })
      .from(jobs)
      .where(inArray(jobs.status, ['pending', 'processing', 'failed']))
      .groupBy(jobs.status);
    const of = (status: string) => rows.find((r) => r.status === status)?.n ?? 0;
    return { pending: of('pending'), processing: of('processing'), failed: of('failed') };
  }
}
