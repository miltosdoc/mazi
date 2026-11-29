# Architecture

Mazi is one Node process and one PostgreSQL database. The process serves the API and the built client, runs the background jobs, and holds the live notification streams. Nothing else is required; email, video calls, Web Push and the AI features each switch on when their settings are present.

## Layers

```
client (React)  ──HTTP──▶  routers  ──▶  storage  ──▶  PostgreSQL
                             │             ▲
                             ▼             │
                           utils ──────────┘        shared/ (types and rules used by both sides)
```

- **`server/routers/`** — HTTP only: parse the request, check who is asking, call the domain, shape the answer. One file per domain, registered in `server/routes.ts`. Sign-in itself (sessions, the password and Google strategies, the `requireAuth` / `requireAdmin` / `requireConsent` guards) is `server/auth.ts`; its routes are the `registration`, `account`, `password-reset` and `session` routers, and their rate limits are in `server/utils/auth-rate-limits.ts`.
- **`server/storage/`** — where the database is queried (the ballot box in `server/voting/` aside). One module per domain, each a class with methods named for what they return. `server/storage.ts` exports one instance of each. A write that spans several rows (registering a member with their consent, drawing a jury, using a reset link, editing a draft poll) is one method and one transaction.
- **`server/utils/`** — domain logic that is not a query: the proposal state machine, sortition, the amendment merger, notifications, the job queue, the AI clients.
- **`server/voting/`** — the ballot box behind the `VotingBackend` interface, including the hash chain every ballot is appended to (`vote-chain.ts`). It owns the ballot tables and queries them itself; the deliberation side never touches how a vote is secured.
- **`shared/`** — imported by both client and server: the database schema (`shared/db/`), and the rules that must agree on both sides (vote kinds and majorities, the proposal lifecycle, community settings, the consent text).

### The boundary, and where it is not yet kept

`scripts/check-modularity.cjs` runs in CI and enforces:

- only `server/storage/` and the ballot box in `server/voting/` query the database. No router, no utility, no other file under `server/` imports the database client or the query builder. Four files are named exceptions, each with its reason in the script: `db.ts` creates the pools, `index.ts` and `auth.ts` hand a pool to shutdown, the notification bridge and the session store, and `seed-demo.ts` is a script;
- a router does not import another domain's storage or utilities;
- nothing under `utils`, `storage`, `voting` or `economy` imports from a router.

A domain's routes may be spread over several files, each about one thing: proposals are `proposals`, `proposal-lifecycle`, `proposal-voting` and `proposal-sortition`; communities are `communities`, `community-members` and `community-removals`; sign-in is `auth.ts` with `registration`, `account`, `password-reset` and `session`. The longest routers left are `media`, `livekit` and `surveys`, at 600 to 660 lines each.

## The database

- **`shared/db/`** holds the schema as fifteen modules by domain: `users`, `communities`, `proposals`, `amendments`, `sortition`, `debate`, `voting`, `economy`, `platform`, `media`, `conferences`, `notifications`, `forum`, `moderation`, `common`. `shared/schema.ts` re-exports them all; import from there.
- **`migrations/`** is how a database is built and changed: ordered SQL files applied by `npm run db:migrate`. The schema modules describe tables for the application's queries; the migrations also create what the schema does not declare — partial unique indexes, check constraints, most plain indexes. See [MIGRATION_STRATEGY.md](MIGRATION_STRATEGY.md).
- **`server/utils/database-guard.ts`** lists the unique rules the application relies on (first among them: an anonymous voting token can be used once) and stops a production server whose database lacks one.
- Every foreign key has an index on the referencing column; a test fails if one is added without.
- **`server/db.ts`** owns the connection pools. The main pool has a connection timeout and a statement timeout. An optional second pool (`VOTE_DATABASE_URL`) connects as a restricted role that cannot read identity tables, for the anonymous vote path.

## A proposal's life

Defined in `shared/proposal-lifecycle.ts` and `shared/proposal-kinds.ts`.

```
draft ─▶ review ─▶ author_review ─▶ community_signal ─▶ sortition_synthesis ─▶ voting ─▶ decided
                                                                                  └────▶ archived
```

A member sees three stages: being co-drafted, being voted on, over. What happens in co-drafting depends on the kind: a *decision* or *statute* collects amendments to a text; an *election* collects candidacies; a *poll* collects answers. The community's settings fix, per kind, whether it may be started at all, how long it runs, the majority and the quorum. Transitions are validated in `server/utils/proposal-state-machine.ts`; deadlines are advanced by a background job.

## Voting

`server/voting/` selects a backend from `VOTING_BACKEND`.

- **`hash-chain`** (default). Each ballot row carries the hash of the previous one. New proposals vote anonymously: the browser makes a token, blinds it, the server signs it without seeing it (RFC 9474), the browser unblinds it and casts the ballot with it on a separate, unauthenticated request after a delay it chooses itself (90 seconds plus a random wait by default; the server refuses a ballot cast before the time written into its token). The server records that a member took a signature and, separately, that a token voted; it cannot join the two. The unique index on (proposal, token) is what prevents a token voting twice.
- **`electionguard`** — an in-house ElectionGuard 2.1 implementation (`packages/voting-sdk`). Development only: guardian secrets are held server-side, so it is refused in production.

The chain's head can be anchored outside the server: `server/voting/chain-anchor.ts` commits it to a public repository every ten minutes and timestamps it through OpenTimestamps. See [VOTE_CHAIN_ANCHORING.md](VOTE_CHAIN_ANCHORING.md) and `docs/compliance/04_ANONYMOUS_VOTING_DESIGN.md`.

The routes on this path are never logged per request, and their errors are counted, not written: a timestamped line would let someone correlate taking a signature with casting a ballot. The list is in `server/utils/route-error.ts`.

## Background work

- **Job queue** (`server/utils/job-queue.ts`, table access in `server/storage/jobs.ts`): jobs are rows in `jobs`. A worker takes one with a single statement that selects, locks (`FOR UPDATE SKIP LOCKED`) and marks it, so any number of instances can work the queue without two taking the same job. Each pass drains whatever is due. A failed job is retried after 30 s, 2 min and 8 min, then marked failed; a job whose instance died is taken again after 30 minutes; finished jobs are deleted after 7 days. `/api/ready` reports how many are waiting, running and failed.
- **Periodic jobs** (`server/utils/job-handlers.ts`): phase advance, sortition timeouts, reminders, conference reminders, retention, chain anchoring, removal votes, Discord posts. Each tick first makes an atomic claim in `scheduled_sweeps` (`server/utils/sweep-claim.ts`); only the instance that wins runs it.

## Notifications

A notification is a row first. Live delivery is on top: the browser holds a server-sent-events stream (`/api/sortition-notifications/stream`) and `server/utils/notification-bus.ts` pushes events to it. The bus emits in-process and also through PostgreSQL `NOTIFY`, and every instance `LISTEN`s, so a member connected to one instance receives what another raised. Email and Web Push are separate, optional channels.

## More than one instance

Shared through PostgreSQL: sessions, the job queue, periodic-job claims, live notifications. Still per instance: request rate limits (an in-memory counter in each process) and the one-time codes of the Android sign-in hand-off (`server/auth.ts`). See the runbook for what that means in practice.

## Failure and shutdown

- A handler that answers 500 first calls `reportRouteError` (`server/utils/route-error.ts`): logged with method, path and stack, and sent to Sentry when configured. A test fails if one does not.
- A handler that does not catch its own errors still answers. Express 4 drops a rejected async handler and leaves the request without a response; `forwardAsyncErrors` (`server/utils/async-routes.ts`) wraps every route so the rejection reaches the final error handler, which answers 500 with a fixed message and reports it the same way. The error's own text goes to the log, never to the caller.
- `GET /api/health` is liveness; `GET /api/ready` is readiness and answers 503 while stopping, when the database is unreachable, or when it lacks a required rule.
- `SIGTERM` and `SIGINT` start an orderly stop (`server/utils/lifecycle.ts`): refuse new requests, finish those in flight, stop the timers and the notification listener, close the pools; exit regardless after `SHUTDOWN_GRACE_MS`.

## Personal data

Accounts hold a name, a username and an email address. What a member writes and how they vote may, depending on the community, be special-category data; explicit consent to the current text (`shared/consent.ts`) is required before any such action, and its hash is recorded. Export and erasure are self-service (`/api/user/data-export`, `/api/user/erasure-request`); erasing a member detaches their ballots without breaking the chain. Proposal text is sent only to an AI endpoint the operator has configured. The compliance file is in `docs/compliance/`, and [MAZI_ANNEX.md](compliance/MAZI_ANNEX.md) says what in it still applies.

## The client

React 18 with Vite, Tailwind and TanStack Query; routing with wouter. Pages are in `client/src/pages`, strings in `client/src/locales` (`npm run check:i18n` keeps Greek and English in step). The Android app (`mobile/`) is a Capacitor wrapper that loads the deployed site.
