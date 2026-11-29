/**
 * The text of the whole database schema, for tests that check a declaration
 * by reading the source. The schema is one module per domain under
 * shared/db, re-exported by shared/schema.ts.
 */
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../../shared/db/', import.meta.url);

export function schemaSource(): string {
  return readdirSync(dir).filter((f) => f.endsWith('.ts')).sort()
    .map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
}
