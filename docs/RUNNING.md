# Running Mazi

The complete runbook: what to install, what to configure, and which services
to start. Mazi is one Node process and one PostgreSQL database.

## 1. Prerequisites

| Tool | Version | Used for |
|---|---|---|
| Node.js | 20+ | the main application (API + client) |
| npm | 10+ | dependency install, scripts |
| PostgreSQL | 14+ | the single shared database |
| Python | 3.11+ | the ballot-validation service |

## 2. Install

```bash
git clone https://github.com/miltosdoc/mazi.git
cd mazi

# Node app + the @mazi/voting workspace package
npm install
```

## 3. Database

Mazi uses one PostgreSQL database with the `pgcrypto` extension (part of the
standard PostgreSQL contrib package). Create it, then build it:

```bash
createdb mazi
npm run db:migrate   # applies every file in migrations/, in order
```

`db:migrate` is the only supported way to build or update a database. Do
not use `drizzle-kit push`: `shared/schema.ts` does not declare everything
the migrations create (among them the rule that an anonymous voting token
can be used once), so a pushed database is missing rules the application
relies on, and pushing onto a migrated database offers to drop them. The
server checks for those rules at start-up and refuses to run in production
without them.

Optional demo content:

```bash
npm run db:seed      # demo communities, proposals, users
```

## 4. Environment

Copy `.env.example` to `.env`. Key variables:

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | `postgresql://USER@localhost:5432/mazi` |
| `SESSION_SECRET` | yes | any long random string |
| `PORT` | no | Node app port (default 3000; dev commonly 3001) |
| `VOTING_BACKEND` | no | `hash-chain` (default) or `electionguard` |
| `EG_GUARDIANS` / `EG_THRESHOLD` | no | ElectionGuard trustee quorum (dev: 1-of-1) |
| `LLM_API_KEY` / `LLM_API_URL` | no | proposal quality validation |

## 5. Start the services

Start PostgreSQL, then the app (or `docker compose up` for both).

### PostgreSQL
Your system PostgreSQL service — port **5432**. Everything depends on it.

### Mazi app (Node) — port 3001
```bash
PORT=3001 npm run dev
```
Serves the API and, via Vite middleware, the client. Health:
`curl http://localhost:3001/api/health`.

### More than one instance
The app can run as several instances behind a load balancer against the same
database. Sessions are stored in PostgreSQL, periodic jobs are claimed so
each runs once per interval, and live notifications cross instances through
PostgreSQL `LISTEN`/`NOTIFY`. Two things are still per-instance: the request
rate limits (each instance counts separately, so the effective limit is the
configured one times the number of instances) and the one-time codes of the
Android sign-in hand-off (use sticky sessions, or one instance, if the Android
app is in use). Keep `DB_POOL_MAX` × instances below PostgreSQL's
`max_connections`.

| Variable | Default | Meaning |
|---|---|---|
| `DB_POOL_MAX` | 10 | Connections per instance |
| `DB_CONNECT_TIMEOUT_MS` | 10000 | A request fails if no connection is free within this |
| `DB_STATEMENT_TIMEOUT_MS` | 30000 | PostgreSQL cancels a statement that runs longer |
| `DB_IDLE_TIMEOUT_MS` | 30000 | An idle connection is closed after this |
| `SHUTDOWN_GRACE_MS` | 15000 | On SIGTERM, how long requests in flight get to finish |

Connections ask for UTC and the statement timeout as start-up parameters. A
pooler in front of PostgreSQL has to pass them through (for PgBouncer:
`ignore_startup_parameters = options`, and set the time zone and timeout on
the database role instead).

### Health checks
- `GET /api/health` — the process is up and reaches the database (liveness).
- `GET /api/ready` — send traffic here: 503 while the process is stopping,
  the database is unreachable, or the database was not built from the
  migrations. It also reports how many requests have failed since start.

> **Retired:** the former Python `economy-service` is gone. Participation Points
> are now implemented natively in the Node app (`server/economy/`) — there is
> no separate economy process to run.

## 6. Verify it's up

```bash
curl http://localhost:3001/api/health        # → {"status":"healthy",...}
curl http://localhost:3001/api/ballot/health # → ballot-validator healthy
```

## 7. Common issues

| Symptom | Cause / fix |
|---|---|
| `EADDRINUSE` on dev restart | A prior `tsx watch` didn't release the port: `lsof -ti tcp:3001 \| xargs kill -9`, then restart. |
| App vanishes after several edits | `tsx watch` can crash on rapid reloads — same fix as above. |
| Voting shows `0` results / wrong backend | Check `VOTING_BACKEND`; restart the app after changing env. |

## 8. Quality checks

```bash
npx tsc --noEmit                    # TypeScript
npm run check:i18n                  # en/el translation-key parity
node scripts/check-modularity.cjs   # module-boundary rules
npm test                            # unit + integration tests
```
