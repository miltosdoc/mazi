/**
 * The migrations are the only way a Mazi database is built. Two things must
 * hold for that to work: every SQL file is registered in the journal (an
 * unregistered file is never applied), and a database that was built has the
 * rules the application relies on.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { hasDatabase } from '../helpers/database';

const root = new URL('../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');

describe('migration journal', () => {
  const journal = JSON.parse(read('migrations/meta/_journal.json')) as { entries: Array<{ idx: number; when: number; tag: string }> };
  const files = readdirSync(new URL('migrations/', root)).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -4)).sort();

  it('registers every migration file, and nothing else', () => {
    expect(journal.entries.map((e) => e.tag).sort()).toEqual(files);
  });

  it('lists them in file order with increasing timestamps', () => {
    const order = [...files].sort((a, b) => (a.slice(0, 4) + (a[4] === '_' ? '0' : '1') + a).localeCompare(b.slice(0, 4) + (b[4] === '_' ? '0' : '1') + b));
    expect(journal.entries.map((e) => e.tag)).toEqual(order);
    journal.entries.forEach((e, i) => {
      expect(e.idx).toBe(i);
      if (i > 0) expect(e.when).toBeGreaterThan(journal.entries[i - 1].when);
    });
  });

  it('is what CI, the Docker entrypoint and the npm scripts use', () => {
    expect(read('.github/workflows/ci.yml')).toMatch(/drizzle-kit migrate/);
    expect(read('.github/workflows/ci.yml')).not.toMatch(/drizzle-kit push/);
    expect(read('docker-entrypoint.sh')).not.toMatch(/drizzle-kit migrate \|\|/);
    expect(JSON.parse(read('package.json')).scripts['db:push']).toBeUndefined();
  });
});

describe('rules the application relies on the database to enforce', () => {
  const guard = read('server/utils/database-guard.ts');

  it('are each created by a migration', () => {
    const sql = readdirSync(new URL('migrations/', root)).filter((f) => f.endsWith('.sql')).map((f) => read(`migrations/${f}`)).join('\n');
    const names = [...guard.matchAll(/^  '([a-z_]+)',/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThanOrEqual(10);
    for (const name of names) expect(sql, name).toContain(name);
  });

  it('are checked before the server takes requests', () => {
    const index = read('server/index.ts');
    expect(index.indexOf('assertDatabaseRules()')).toBeGreaterThan(-1);
    expect(index.indexOf('assertDatabaseRules()')).toBeLessThan(index.indexOf('registerRoutes(app)'));
  });

  it.skipIf(!hasDatabase)('exist in the database under test', async () => {
    const { missingDatabaseRules } = await import('../../server/utils/database-guard');
    expect(await missingDatabaseRules()).toEqual([]);
  });
});
