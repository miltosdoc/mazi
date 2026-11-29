#!/usr/bin/env node
/**
 * Writes docs/API.md from the routers themselves, so the list of endpoints
 * cannot drift from the code:
 *
 *   node scripts/list-routes.mjs          # rewrite docs/API.md
 *   node scripts/list-routes.mjs --check  # exit 1 if it is out of date
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sources = [
  ...fs.readdirSync(path.join(ROOT, 'server/routers')).filter((f) => f.endsWith('.ts') && f !== 'index.ts').sort().map((f) => `server/routers/${f}`),
  'server/auth.ts',
];
const ROUTE = /\bapp\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2\s*,([^\n]*)/g;

const access = (rest) => {
  if (/requireAdmin/.test(rest)) return 'platform admin';
  if (/requireAuth/.test(rest)) return /requireConsent/.test(rest) ? 'member, consent given' : 'member';
  return 'anyone';
};

let total = 0;
const sections = [];
for (const file of sources) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const rows = [];
  for (const m of text.matchAll(ROUTE)) rows.push(`| \`${m[1].toUpperCase()}\` | \`${m[3]}\` | ${access(m[4])} |`);
  if (rows.length === 0) continue;
  total += rows.length;
  sections.push(`## ${path.basename(file, '.ts')}\n\n\`${file}\` — ${rows.length} endpoints\n\n| Method | Path | Who may call |\n|---|---|---|\n${rows.join('\n')}`);
}

const doc = `# API reference

Generated from the routers by \`node scripts/list-routes.mjs\`. Do not edit by hand; a test fails when this file is out of date.

${total} endpoints. "Who may call" is read from the middleware on the route line: **anyone**, a signed-in **member**, a member who has **given consent** to the current privacy text, or a **platform admin**. It is the first gate only: most routes then check community membership or role inside the handler, and some "anyone" routes still answer 401 or 403 from inside. Every state-changing request also needs the CSRF token from \`GET /api/csrf\`.

Errors are JSON: \`{ "message": "…" }\` with a 4xx or 5xx status. An unknown \`/api\` path is a 404 in the same form.

${sections.join('\n\n')}
`;

const target = path.join(ROOT, 'docs/API.md');
if (process.argv.includes('--check')) {
  if (fs.readFileSync(target, 'utf8') !== doc) { console.error('docs/API.md is out of date; run: node scripts/list-routes.mjs'); process.exit(1); }
  console.log(`docs/API.md is up to date (${total} endpoints)`);
} else {
  fs.writeFileSync(target, doc);
  console.log(`wrote docs/API.md (${total} endpoints)`);
}
