/**
 * The background queue: a job is taken by one worker, a failure is retried
 * later rather than at once, an abandoned job is taken again, and finished
 * jobs do not pile up for ever.
 *
 * Needs a database; skipped without one.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { hasDatabase } from '../helpers/database';
import { retryDelaySeconds } from '../../server/storage/jobs';

const TYPE = `test_job_${process.pid}`;

async function load() {
  const [{ db }, { jobs }, orm, { jobRepo }] = await Promise.all([
    import('../../server/db'), import('../../shared/schema'), import('drizzle-orm'), import('../../server/storage'),
  ]);
  return { db, jobs, orm, jobRepo };
}
const add = async (id: string, extra: Record<string, unknown> = {}) => {
  const { db, jobs } = await load();
  // Created far in the past so these are taken before any job the server's own sweeps queued.
  await db.insert(jobs).values({ id, type: TYPE, payload: { type: TYPE, data: {} }, priority: 'high', createdAt: new Date('2000-01-01'), ...extra } as any);
};
const clear = async () => {
  if (!hasDatabase) return;
  const { db, jobs, orm } = await load();
  await db.delete(jobs).where(orm.eq(jobs.type, TYPE));
};
beforeEach(clear);
afterAll(clear);

describe('retry delay', () => {
  it('grows with each attempt and is capped', () => {
    expect([1, 2, 3].map(retryDelaySeconds)).toEqual([30, 120, 480]);
    expect(retryDelaySeconds(20)).toBe(3600);
  });
});

describe.skipIf(!hasDatabase)('job queue', () => {
  it('hands one job to one worker', async () => {
    const { jobRepo } = await load();
    await add(`${TYPE}-a`);
    const taken = await Promise.all([jobRepo.claimNext(), jobRepo.claimNext(), jobRepo.claimNext()]);
    expect(taken.filter((job) => job?.id === `${TYPE}-a`)).toHaveLength(1);
    expect((await jobRepo.get(`${TYPE}-a`))?.status).toBe('processing');
  });

  it('reads the retry counters, retries later, and gives up after the last attempt', async () => {
    const { jobRepo } = await load();
    await add(`${TYPE}-b`, { maxRetries: 2 });
    expect((await jobRepo.claimNext())?.id).toBe(`${TYPE}-b`);

    expect(await jobRepo.fail(`${TYPE}-b`, 'mail server down')).toBe('pending');
    const afterFirst = await jobRepo.get(`${TYPE}-b`);
    expect(afterFirst?.retryCount).toBe(1);
    expect(afterFirst!.runAfter.getTime()).toBeGreaterThan(afterFirst!.createdAt.getTime());
    // Not due yet: the worker does not hammer what just failed.
    expect((await jobRepo.claimNext())?.id).not.toBe(`${TYPE}-b`);

    expect(await jobRepo.fail(`${TYPE}-b`, 'mail server down')).toBe('pending');
    expect(await jobRepo.fail(`${TYPE}-b`, 'mail server down')).toBe('failed');
    expect((await jobRepo.get(`${TYPE}-b`))?.status).toBe('failed');

    expect(await jobRepo.retryFailed()).toBeGreaterThanOrEqual(1);
    expect((await jobRepo.claimNext())?.id).toBe(`${TYPE}-b`);
  });

  it('takes a job again when the instance that held it died', async () => {
    const { jobRepo } = await load();
    await add(`${TYPE}-c`, { status: 'processing', startedAt: new Date(Date.now() - 31 * 60_000) });
    await add(`${TYPE}-d`, { status: 'processing', startedAt: new Date(), createdAt: new Date('2000-01-02') });
    expect((await jobRepo.claimNext())?.id).toBe(`${TYPE}-c`);
    // One that started a moment ago is someone's job in hand and is left alone.
    expect((await jobRepo.claimNext())?.id).not.toBe(`${TYPE}-d`);
  });

  it('deletes finished jobs past retention and keeps the rest', async () => {
    const { jobRepo } = await load();
    const old = new Date(Date.now() - 8 * 86_400_000);
    await add(`${TYPE}-e`, { status: 'completed', completedAt: old });
    await add(`${TYPE}-f`, { status: 'failed', completedAt: null, createdAt: old });
    await add(`${TYPE}-g`, { status: 'completed', completedAt: new Date() });
    await add(`${TYPE}-h`, { status: 'pending', createdAt: old, runAfter: new Date(Date.now() + 3_600_000) });
    await jobRepo.deleteFinishedOlderThan(7);
    expect(await jobRepo.get(`${TYPE}-e`)).toBeNull();
    expect(await jobRepo.get(`${TYPE}-f`)).toBeNull();
    expect(await jobRepo.get(`${TYPE}-g`)).not.toBeNull();
    expect(await jobRepo.get(`${TYPE}-h`)).not.toBeNull();
  });
});

describe('the worker', () => {
  it('drains the queue in one pass and never runs two passes at once', async () => {
    const source = (await import('node:fs')).readFileSync(new URL('../../server/utils/job-queue.ts', import.meta.url), 'utf8');
    const worker = source.slice(source.indexOf('export function startWorker('));
    expect(worker).toMatch(/if \(pass \|\| stopped\) return;/);
    expect(worker).toMatch(/if \(!await processNextJob\(\)\) return;/);
    expect(worker).toMatch(/if \(pass\) await pass;/);
  });
});
