#!/usr/bin/env node
/**
 * Creates the next migration file and registers it in the journal.
 *
 *   node scripts/add-migration.mjs describe_the_change
 *
 * drizzle-kit migrate applies only what migrations/meta/_journal.json lists,
 * so a migration that is not registered never runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const name = process.argv[2];
if (!name || !/^[a-z0-9_]+$/.test(name)) {
  console.error('usage: node scripts/add-migration.mjs name_in_snake_case');
  process.exit(1);
}
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const journalPath = path.join(dir, 'meta', '_journal.json');
const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
const numbers = fs.readdirSync(dir).map((f) => /^(\d{4})/.exec(f)?.[1]).filter(Boolean).map(Number);
const next = String(Math.max(...numbers) + 1).padStart(4, '0');
const tag = `${next}_${name}`;
const last = journal.entries[journal.entries.length - 1];
journal.entries.push({ idx: last.idx + 1, version: '7', when: Math.max(Date.now(), last.when + 1), tag, breakpoints: true });
fs.writeFileSync(path.join(dir, `${tag}.sql`), `-- ${tag}\n--\n-- What this changes and why.\n\n`);
fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2) + '\n');
console.log(`created migrations/${tag}.sql and registered it in the journal`);
