/**
 * A failure must be visible to the operator, a stop must be orderly, and a
 * load balancer must be able to tell whether to send requests here.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { EventEmitter } from 'node:events';

const root = new URL('../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');

describe('route errors', () => {
  it('are reported by every handler that answers 500', () => {
    const files = [...readdirSync(new URL('server/routers/', root)).map((f) => `server/routers/${f}`), 'server/auth.ts'];
    const silent: string[] = [];
    for (const file of files) {
      const src = read(file);
      for (const m of src.matchAll(/catch\s*(\([^)]*\))?\s*\{([^{}]|\{[^{}]*\})*?res\.status\(500\)/g)) {
        if (!/reportRouteError|logger\.|console\.(error|warn)/.test(m[0])) silent.push(`${file}: ${m[0].slice(0, 60)}`);
      }
    }
    expect(silent).toEqual([]);
  });

  it('logs the failure with its path, and counts it', async () => {
    vi.resetModules();
    const { logger } = await import('../../server/utils/logger');
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const { reportRouteError, routeFailureCounts } = await import('../../server/utils/route-error');
    reportRouteError({ method: 'POST', path: '/api/communities/3/proposals', user: { id: 5 } }, new Error('relation missing'));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toContain('POST /api/communities/3/proposals failed: relation missing');
    expect(routeFailureCounts()).toEqual({ total: 1, unlinkable: 0 });
    spy.mockRestore();
  });

  it('only counts a failure on an anonymous-voting path, and writes nothing', async () => {
    vi.resetModules();
    const { logger } = await import('../../server/utils/logger');
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const { reportRouteError, routeFailureCounts, isUnlinkablePath } = await import('../../server/utils/route-error');
    reportRouteError({ method: 'POST', path: '/api/proposals/9/anonymous-vote' }, new Error('params: token=abc choice=yes'));
    reportRouteError({ method: 'POST', path: '/api/proposals/9/blind-sign' }, new Error('x'));
    expect(spy).not.toHaveBeenCalled();
    expect(routeFailureCounts()).toEqual({ total: 2, unlinkable: 2 });
    expect(isUnlinkablePath('/api/proposals/9/vote')).toBe(false);
    expect(isUnlinkablePath('/api/surveys/4/respond')).toBe(true);
    spy.mockRestore();
  });

  it('uses the same path list as request logging', () => {
    expect(read('server/index.ts')).toMatch(/const isVoteEndpoint = isUnlinkablePath;/);
  });
});

describe('shutdown', () => {
  it('closes the server, then runs the registered stops in reverse order', async () => {
    vi.resetModules();
    const { lifecycle } = await import('../../server/utils/lifecycle');
    const order: string[] = [];
    const server = Object.assign(new EventEmitter(), {
      close: (cb: () => void) => { order.push('server'); cb(); },
      closeIdleConnections: () => {}, closeAllConnections: () => {},
    });
    lifecycle.onShutdown('first', () => { order.push('first'); });
    lifecycle.onShutdown('failing', () => { throw new Error('boom'); });
    lifecycle.onShutdown('last', async () => { order.push('last'); });
    expect(lifecycle.shuttingDown).toBe(false);
    await lifecycle.shutdown(server as any, 'test');
    expect(order).toEqual(['server', 'last', 'first']);
    expect(lifecycle.shuttingDown).toBe(true);
    await lifecycle.shutdown(server as any, 'again');
    expect(order).toHaveLength(3);
  });

  it('is wired for the job queue, the notification bridge and the database pool', () => {
    const index = read('server/index.ts');
    for (const name of ['job queue', 'notification bridge', 'database pool']) expect(index).toContain(`lifecycle.onShutdown('${name}'`);
    expect(index).toMatch(/lifecycle\.install\(server\)/);
  });
});

describe('health and readiness', () => {
  const misc = read('server/routers/misc.ts');
  it('do not hand error text to an anonymous caller', () => {
    expect(misc).not.toMatch(/error: String\(error\)/);
  });
  it('answer 503 while stopping or when the database is incomplete', () => {
    expect(misc).toMatch(/app\.get\("\/api\/ready"/);
    expect(misc).toMatch(/reason: 'shutting_down'/);
    expect(misc).toMatch(/reason: 'database_incomplete'/);
  });
});

describe('documentation', () => {
  it('has an API reference that matches the routers', async () => {
    const { execFileSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const out = execFileSync('node', [fileURLToPath(new URL('scripts/list-routes.mjs', root)), '--check'], { encoding: 'utf8' });
    expect(out).toMatch(/up to date/);
  });

  it('has no dead relative links in the README and the current docs', async () => {
    const { existsSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const docs = ['README.md', 'CONTRIBUTING.md', 'docs/README.md', 'docs/ARCHITECTURE.md', 'docs/RUNNING.md', 'docs/MIGRATION_STRATEGY.md', 'docs/TESTS.md', 'docs/compliance/MAZI_ANNEX.md', 'server/README.md'];
    const dead: string[] = [];
    for (const doc of docs) {
      const base = new URL(doc, root);
      for (const m of read(doc).matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)(#[^)]*)?\)/g)) {
        if (!existsSync(fileURLToPath(new URL(m[1], base)))) dead.push(`${doc} -> ${m[1]}`);
      }
    }
    expect(dead).toEqual([]);
  });
});

describe('async handlers', () => {
  it('a rejected handler reaches the error handler instead of hanging', async () => {
    const { forwardRejection } = await import('../../server/utils/async-routes');
    const failure = new Error('connection terminated');
    const next = vi.fn();
    forwardRejection(async () => { throw failure; })({} as any, {} as any, next);
    await new Promise((resolve) => setImmediate(resolve));
    expect(next).toHaveBeenCalledWith(failure);
  });

  it('a handler that throws synchronously reaches it too, and error handlers are left alone', async () => {
    const { forwardRejection } = await import('../../server/utils/async-routes');
    const failure = new Error('boom');
    const next = vi.fn();
    forwardRejection(() => { throw failure; })({} as any, {} as any, next);
    expect(next).toHaveBeenCalledWith(failure);
    const errorHandler = (_e: unknown, _q: unknown, _s: unknown, _n: unknown) => {};
    expect(forwardRejection(errorHandler)).toBe(errorHandler);
    expect(forwardRejection('/api/x')).toBe('/api/x');
  });

  it('every routing method of the app is wrapped before routes are registered', () => {
    const index = read('server/index.ts');
    expect(index.indexOf('forwardAsyncErrors(app)')).toBeGreaterThan(-1);
    expect(index.indexOf('forwardAsyncErrors(app)')).toBeLessThan(index.indexOf('registerRoutes(app)'));
    expect(index).toMatch(/app\.use\(answerUnhandledError\)/);
  });

  it('a 500 never carries the error text; a client error keeps its own', async () => {
    const { answerUnhandledError } = await import('../../server/utils/async-routes');
    const answer = (err: unknown, path = '/api/surveys/1') => {
      const res: any = { headersSent: false, status: vi.fn(), json: vi.fn() };
      res.status.mockReturnValue(res);
      answerUnhandledError(err, { method: 'GET', path } as any, res, vi.fn());
      return res;
    };
    const internal = answer(new Error('duplicate key value (choice)=(yes)'));
    expect(internal.status).toHaveBeenCalledWith(500);
    expect(internal.json).toHaveBeenCalledWith({ message: 'Internal Server Error' });
    const tooLarge = answer(Object.assign(new Error('request entity too large'), { status: 413 }));
    expect(tooLarge.status).toHaveBeenCalledWith(413);
    expect(tooLarge.json).toHaveBeenCalledWith({ message: 'request entity too large' });
  });
});

describe('SQL is never built from a request', () => {
  const sourceFiles = (dir: string): string[] => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(`${dir}${entry.name}/`) : entry.name.endsWith('.ts') ? [`${dir}${entry.name}`] : []);

  it('raw SQL text appears in one place, with identifiers fixed in the file', () => {
    const users = sourceFiles('server/').filter((file) => /sql\.raw\(/.test(read(file)));
    expect(users).toEqual(['server/storage/analytics.ts']);
    expect(read('server/storage/analytics.ts')).toMatch(/never taken from a request/);
  });

  it('notification preferences accept switches and a number of hours, and nothing else', async () => {
    const { preferenceUpdateSchema } = await import('../../server/utils/notifications');
    expect(preferenceUpdateSchema.safeParse({ vote_started: false, reminder_hours_before: 12 }).success).toBe(true);
    expect(preferenceUpdateSchema.safeParse({}).success).toBe(true);
    for (const hostile of [
      { vote_started: "true; UPDATE users SET is_admin = true; --" },
      { vote_started: 'true' },
      { reminder_hours_before: '24; DROP TABLE users' },
      { reminder_hours_before: 0 },
      { reminder_hours_before: 1.5 },
      { is_admin: true },
      { user_id: 1 },
    ]) expect(preferenceUpdateSchema.safeParse(hostile).success, JSON.stringify(hostile)).toBe(false);
  });
});
