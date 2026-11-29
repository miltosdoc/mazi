# Database migrations

Mazi's database is built and changed by the SQL files in `migrations/`, applied in order by `drizzle-kit migrate` (`npm run db:migrate`). That is the only supported path, for a new database and for an existing one.

## Why not `drizzle-kit push`

`shared/schema.ts` describes the tables for the application's queries. It does not declare everything the migrations create: partial unique indexes, check constraints, some foreign keys and most plain indexes exist only in SQL. One of them, `proposal_votes_token_unique`, is what stops an anonymous voting token from being cast twice. A database made with `push` lacks these, and `push` against a migrated database proposes to drop them. `server/utils/database-guard.ts` lists the rules the application depends on and stops a production server that is missing any.

## Adding a migration

```bash
node scripts/add-migration.mjs describe_the_change
```

This creates `migrations/NNNN_describe_the_change.sql` with the next number and registers it in `migrations/meta/_journal.json`. `drizzle-kit migrate` applies only files listed in the journal, so a file that is not registered never runs; `tests/integration/migrations-contract.test.ts` fails if one is missing.

Then:

1. Write the SQL by hand. Make it safe to run twice (`IF NOT EXISTS`, `IF EXISTS`).
2. Make the matching change in the domain module under `shared/db/` (re-exported by `shared/schema.ts`) so the application's types agree.
3. Run `npm run db:migrate` against a scratch database and run the tests against it.

`drizzle-kit generate` is not used: the snapshot under `migrations/meta/` describes only the first migration.

## History

Migrations `0000`–`0066` come from AgoraX, where only the first twelve were in the journal and the rest were applied to the live database by hand. Three things were fixed for Mazi so that the files alone build a complete database:

- every file is registered in the journal;
- `0035a` creates nine columns and one table that had reached the live database through `push` and were in no migration;
- `0068` drops two unused tables from the first migration that the schema never declared.

## Deployment

The Docker entrypoint runs `drizzle-kit migrate` and stops if it fails.
