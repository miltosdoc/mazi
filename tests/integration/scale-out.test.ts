/**
 * What has to hold for Mazi to run as more than one server instance: live
 * notifications cross instances, periodic jobs run once, and the pool cannot
 * hang a request forever.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { hasDatabase } from '../helpers/database';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

const event = (userId: number, message: string | null = 'hello') => ({
  userId, type: 'vote_started', title: 't', message, proposalId: 1, sortitionBodyId: null,
  communityId: 2, actionUrl: '/p/1', createdAt: '2026-11-29T10:00:00.000Z',
});

describe('notification bus across instances', () => {
  it('delivers locally at once and hands the event to NOTIFY', async () => {
    vi.resetModules();
    const { notificationBus, decodeFromNotify } = await import('../../server/utils/notification-bus');
    const sent: string[] = [];
    const client = Object.assign(new EventEmitter(), { connect: async () => {}, query: async () => {}, end: async () => {} });
    const stop = notificationBus.bridge(async (p) => { sent.push(p); }, () => client as any);
    const got: unknown[] = [];
    const off = notificationBus.subscribe(7, (e) => got.push(e));
    notificationBus.publish(event(7));
    expect(got).toHaveLength(1);
    expect(decodeFromNotify(sent[0])?.origin).toBe(notificationBus.instanceId);
    off(); stop();
  });

  it('re-emits what another instance published and ignores its own echo', async () => {
    vi.resetModules();
    const { notificationBus, encodeForNotify, NOTIFY_CHANNEL } = await import('../../server/utils/notification-bus');
    const client = Object.assign(new EventEmitter(), { connect: async () => {}, query: vi.fn(async () => {}), end: async () => {} });
    const stop = notificationBus.bridge(async () => {}, () => client as any);
    await new Promise((r) => setTimeout(r, 0));
    expect(client.query).toHaveBeenCalledWith(`LISTEN ${NOTIFY_CHANNEL}`);
    const got: any[] = [];
    const off = notificationBus.subscribe(9, (e) => got.push(e));
    client.emit('notification', { channel: NOTIFY_CHANNEL, payload: encodeForNotify('another-instance', event(9)) });
    client.emit('notification', { channel: NOTIFY_CHANNEL, payload: encodeForNotify(notificationBus.instanceId, event(9)) });
    client.emit('notification', { channel: 'something_else', payload: encodeForNotify('another-instance', event(9)) });
    client.emit('notification', { channel: NOTIFY_CHANNEL, payload: 'not json' });
    expect(got).toHaveLength(1);
    expect(got[0].userId).toBe(9);
    off(); stop();
  });

  it('keeps the payload under the NOTIFY limit by dropping the message text', async () => {
    const { encodeForNotify, decodeFromNotify } = await import('../../server/utils/notification-bus');
    const wire = encodeForNotify('x', event(1, 'μ'.repeat(9000)));
    expect(Buffer.byteLength(wire)).toBeLessThan(8000);
    expect(decodeFromNotify(wire)?.event.message).toBeNull();
    expect(decodeFromNotify(wire)?.event.title).toBe('t');
  });

  it('reconnects when the listening connection is lost', async () => {
    vi.resetModules();
    const { notificationBus } = await import('../../server/utils/notification-bus');
    const made: EventEmitter[] = [];
    const stop = notificationBus.bridge(async () => {}, () => {
      const c = Object.assign(new EventEmitter(), { connect: async () => {}, query: async () => {}, end: async () => {} });
      made.push(c); return c as any;
    }, 5);
    made[0].emit('error', new Error('connection reset'));
    await new Promise((r) => setTimeout(r, 30));
    expect(made.length).toBe(2);
    stop();
  });
});

describe('periodic jobs', () => {
  it('are all scheduled through the cross-instance claim', () => {
    const src = read('server/utils/job-handlers.ts');
    const start = src.slice(src.indexOf('export function startJobQueue'));
    expect(start.match(/everyAcrossInstances\(/g)?.length).toBe(8);
    expect(start).not.toMatch(/= setInterval\(/);
  });

  it.skipIf(!hasDatabase)('are claimed by one instance per interval', async () => {
    const { claimSweep } = await import('../../server/utils/sweep-claim');
    const name = `test_sweep_${Date.now()}`;
    const claims = await Promise.all(Array.from({ length: 8 }, () => claimSweep(name, 60_000)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await claimSweep(name, 60_000)).toBe(false);
  });
});

describe('connection pool', () => {
  it('has a connection timeout, a statement timeout and an error handler', () => {
    const src = read('server/db.ts');
    expect(src).toMatch(/connectionTimeoutMillis: intEnv\('DB_CONNECT_TIMEOUT_MS', 10_000\)/);
    expect(src).toMatch(/statement_timeout: intEnv\('DB_STATEMENT_TIMEOUT_MS', 30_000\)/);
    expect(src).toMatch(/pool\.on\('error'/);
  });
});

describe('foreign keys', () => {
  it.skipIf(!hasDatabase)('all have an index on the referencing column', async () => {
    const { db } = await import('../../server/db');
    const { sql } = await import('drizzle-orm');
    const result = await db.execute(sql`
      SELECT c.conrelid::regclass::text || '.' || a.attname AS col
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace AND array_length(c.conkey, 1) = 1
        AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1])
    `);
    expect(result.rows.map((r: any) => r.col)).toEqual([]);
  });
});
