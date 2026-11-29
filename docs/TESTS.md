# Tests

```bash
npm test                               # tests/integration
npx vitest run --root . tests/unit     # tests/unit
npm test -w @mazi/voting               # the voting SDK
npx playwright test                    # tests/e2e, against a running server
```

## Against a running server

```bash
SMOKE_BASE_URL=http://localhost:3000 npx tsx scripts/smoke-http.mts
```

Acts as members over HTTP: signs up, is refused a handle or address that differs only in case, creates a community, creates and opens a decision, a co-drafted decision, a statute, an election and a poll, files an amendment, casts two anonymous ballots, tries to vote twice and to reuse a signature with a fresh token, enrolls in the polling panel with a blind signature and answers a poll anonymously, posts in the forum, removes a member (by an admin in a managed community, by a vote of the members in a self-governed one), exports data, deletes an account and signs out. It writes real rows, so use a scratch database.

Add `SMOKE_PROMOTE_ADMIN=1` and `DATABASE_URL` to also run the polling flow an administrator starts: the question bank, a poll created from it, editing the draft, opening, closing, suppressed results below the anonymity floor, methodology and trends. The script then makes its own first account an administrator directly in the database, because no HTTP path does that.

## With and without a database

Most tests need no database: they exercise pure logic, or read the source to hold a contract in place (a route keeps its auth middleware, a migration creates a column the schema declares, every handler that answers 500 reports the error).

Some need PostgreSQL and skip themselves when `DATABASE_URL` is not set (`tests/setup-env.ts` raises the flag, `tests/helpers/database.ts` reads it), so `npm test` is green on a machine with no database: most tests run and the ones that query are skipped. With a database all of them run. To run them:

```bash
createdb mazi_test
export DATABASE_URL=postgresql://localhost/mazi_test
npm run db:migrate
npm test
```

CI does this on every push. A database made with `drizzle-kit push` fails `migrations-contract.test.ts`, deliberately.

## What is held in place

| Area | Tests |
|---|---|
| Database is built by migrations; every file is registered; required unique rules exist | `migrations-contract` |
| Writes that land together or not at all (registration with consent, a jury draw, a reset link used once); handles and addresses unique regardless of case | `atomic-writes` |
| Several instances: notification bridge, one run per periodic job, pool limits, every foreign key indexed | `scale-out` |
| Errors are reported, shutdown is orderly, health and readiness are honest | `robustness` |
| Consent text for general communities; no Gov.gr | `consent-general-communities` |
| AI prompts describe any community and never block criticism | `neutral-ai-prompts` |
| Vote kinds, majorities, quorum, article ballots | `proposal-kinds`, `article-ballot`, `community-settings` and others |
| Vote chain, anchoring, anonymous voting | `chain-anchor`, `electionguard-backend` and others |
| Each feature's route, schema and client contract | one `*-contract` file per feature |

## Not covered

The end-to-end suite needs a running server and browser and is not part of CI. Nothing is load-tested. The notification bridge is tested against a stand-in database client, not two real connections.
