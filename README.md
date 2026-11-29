# Mazi

[![CI](https://github.com/miltosdoc/mazi/actions/workflows/ci.yml/badge.svg)](https://github.com/miltosdoc/mazi/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-CC--BY--NC--4.0-yellow)](LICENSE)

**Where an association, a neighbourhood or a group discusses, votes and decides — with a count anyone can re-verify.**

Mazi gives a community its own forum, votes, statute, library and video calls. Instead of a comment thread and a poll, a proposal moves through a defined path: members amend it together, optionally a randomly drawn jury of members revises it, and it goes to a vote in a sealed, tamper-evident ballot box. Greek and English throughout.

Mazi is derived from [AgoraX](https://github.com/miltosdoc/agorax-platform), the direct-democracy platform, and shares its engine, history and licence. It is the same engine offered to any community: associations, residential buildings, clubs, cooperatives, unions, informal groups.

> **Status: pre-launch.** The engine is complete and tested. Mazi has not yet run in production, has no domain of its own (`mazi.example` is a placeholder throughout), and its legal documents have not been signed off. See [Before launch](#before-launch).

## What a community gets

- **Four kinds of vote.** A *decision*, a *statute* (voted article by article if the community wants), an *election* with candidacies, and a *poll*. Each kind has the majority, quorum and duration the community sets for itself.
- **Co-drafting before the vote.** Members propose amendments and counter-proposals; the author accepts or rejects them, and the community can override a rejection. For elections and polls the same phase collects candidates and answers.
- **Sortition.** A community can have a randomly drawn jury of its members write the final text. The draw is unbiased and auditable.
- **A ballot box that can be checked.** Ballots are anonymous: the server signs a token it cannot see (blind signatures, RFC 9474) and cannot link a ballot to a member. Every ballot is chained to the one before, so removing or altering one breaks every later seal. Fingerprints of open ballot boxes can be published to a public repository and timestamped on Bitcoin. Anyone can check a receipt at `/verify`. Details: [docs/VOTE_CHAIN_ANCHORING.md](docs/VOTE_CHAIN_ANCHORING.md).
- **Self-government or administrators.** A community is *managed* (founder and admins change settings) or *autonomous* (every setting is itself a standing vote of the members). Joining is open, by approval, or by invitation.
- **A constitution that writes itself.** The community's current rules and everything it has decided, assembled into one document with a fingerprint.
- **Forum, library, meetings.** Threaded discussion, shared audio, video and documents, scheduled video calls (self-hosted LiveKit), with in-app, email and Web Push notifications.
- **AI assistance, on your own endpoint.** Drafting a proposal from a description, merging accepted amendments into one text, an abuse check before publication, and podcast and video scripts for a vote. All of it is optional, runs against an endpoint you configure, and falls back to deterministic behaviour without one.
- **Polling panel.** Surveys with an anonymous panel, a methodology reviewer and weighted results. This part is built for polling the Greek public and keeps its Greek demographic questions. See [docs/POLLING.md](docs/POLLING.md).
- **Android app.** A thin wrapper around the web client. See [docs/ANDROID_APP.md](docs/ANDROID_APP.md).

## Who is a member

Mazi does not identify people against any register. An account is an email address; who belongs to a community is decided by that community's own join policy. The database enforces one ballot per account per vote. For a closed association that is the guarantee a membership register gives. In an open community one person can hold several accounts, and a confirmed email address is not required to vote.

## Run it

**You need** Node.js 20+ and PostgreSQL 14+ with the `pgcrypto` extension.

```bash
git clone https://github.com/miltosdoc/mazi.git
cd mazi
npm install
cp .env.example .env        # set DATABASE_URL, SESSION_SECRET, SIGNING_MASTER_KEY
createdb mazi
npm run db:migrate          # builds the database from migrations/
npm run dev                 # http://localhost:3000
```

Mazi is one Node process and one PostgreSQL database. `npm run db:seed` adds demo content. Docker: `docker compose up`. The full runbook, including running several instances behind a load balancer, is [docs/RUNNING.md](docs/RUNNING.md).

Build the database only with `npm run db:migrate`. `drizzle-kit push` produces a database without rules the application depends on; the server refuses to start in production on one. See [docs/MIGRATION_STRATEGY.md](docs/MIGRATION_STRATEGY.md).

## How it is built

```
client/            React 18, Vite, Tailwind, TanStack Query (el/en)
server/
  routers/         HTTP: one file per domain
  storage/         database access: one module per domain
  utils/           domain logic, jobs, AI, notifications
  voting/          the ballot box behind one interface
  economy/         participation points
shared/
  db/              the database schema, one module per domain
  *.ts             rules shared by client and server (vote kinds, lifecycle, consent)
packages/voting-sdk/   ElectionGuard 2.1 implementation (development only)
migrations/        the database, as ordered SQL
mobile/            Android wrapper (Capacitor)
tests/             integration, unit and end-to-end tests
docs/              runbook, architecture, API reference, compliance
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the layers and the rules between them. [docs/API.md](docs/API.md) lists every endpoint and is generated from the code.

## Work on it

```bash
npx tsc --noEmit                  # types
npm test                          # the suite; tests that need a database are skipped without DATABASE_URL
node scripts/check-modularity.cjs # module boundaries
npm run check:i18n                # Greek and English have the same keys
node scripts/list-routes.mjs      # regenerate docs/API.md after changing a route
node scripts/add-migration.mjs name_of_change   # a new, registered migration
```

To run the database tests, point `DATABASE_URL` at a scratch database, run `npm run db:migrate` on it, then `npm test`. CI does exactly that. More in [docs/TESTS.md](docs/TESTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Before launch

Known and open, in the order they matter:

1. **Legal sign-off.** The consent text, privacy notice and terms were adapted from AgoraX without a lawyer's review, and the compliance file was not re-assessed. [docs/compliance/MAZI_ANNEX.md](docs/compliance/MAZI_ANNEX.md) lists what has to be decided.
2. **A domain.** Mail sender, share links and the Android wrapper point at the placeholder `mazi.example`.
3. **Proof on real infrastructure.** Everything here was verified against an in-process PostgreSQL. It has not been run on a PostgreSQL server, in the Docker image, or under load.
4. **Identity.** See [Who is a member](#who-is-a-member). Whether binding votes in open communities need more than an email address is a product decision that has been left as it is.
5. **Artwork.** The M and Z of the logo were drawn to match the original lettering and want a designer's eye.

What the votes do not defend against: a voter's own device being compromised, coercion or vote-selling, and an observer who can watch network traffic in real time. A result has the force the community's own rules give it; Mazi does not make it legally binding.

## Documentation

Start at [docs/README.md](docs/README.md): it says what each document covers and which ones are historical.

## Licence

[CC BY-NC 4.0](LICENSE), © Meditalks eHealth AB. Reuse with attribution; no commercial use without permission.
