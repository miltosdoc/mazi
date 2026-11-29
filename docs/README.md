# Documentation

## Run and operate

| Document | What it is for |
|---|---|
| [RUNNING.md](RUNNING.md) | Install, configure, start; several instances; health checks |
| [MIGRATION_STRATEGY.md](MIGRATION_STRATEGY.md) | How the database is built and changed, and why not `push` |
| [email-setup.md](email-setup.md) | SMTP, sender domain, what is sent |
| [livekit-setup.md](livekit-setup.md) | Video calls: the LiveKit server, TLS, TURN |
| [push-setup.md](push-setup.md) | Web Push keys and the service worker |
| [ANDROID_APP.md](ANDROID_APP.md) | Building and releasing the Android wrapper |

## Understand

| Document | What it is for |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | The layers, the database, voting, jobs, failure and shutdown |
| [API.md](API.md) | Every endpoint. Generated: `node scripts/list-routes.mjs` |
| [DELIBERATION.md](DELIBERATION.md) | The proposal path as a member experiences it |
| [VOTE_CHAIN_ANCHORING.md](VOTE_CHAIN_ANCHORING.md) | The sealed ballot box and how a third party verifies it |
| [POLLING.md](POLLING.md) | The polling panel and its methodology |
| [media-pipeline.md](media-pipeline.md) | Podcast and video scripts, uploads, the feed |
| [TESTS.md](TESTS.md) | What the tests cover and how to run them |
| [SECURITY_AUDIT.md](SECURITY_AUDIT.md) | A past security review of the engine |
| [VERIFIABLE_VOTING_SDK_PLAN.md](VERIFIABLE_VOTING_SDK_PLAN.md) | The ElectionGuard SDK: plan, threat model, what blocks production use |

## Legal and compliance

[compliance/](compliance/). Read [compliance/MAZI_ANNEX.md](compliance/MAZI_ANNEX.md) first: the rest was written for AgoraX and has not been re-assessed for Mazi.

## Where Mazi came from

- [generalization-plan.md](generalization-plan.md) — the audit of AgoraX and what was changed to make Mazi.
- [history/](history/) — AgoraX-era plans, specifications and research. They describe decisions and states that no longer hold (a Python ballot service, Gov.gr verification, a storage layer that had not been split yet). Kept for the reasoning; do not follow them as instructions.
- [explainer/](explainer/) and [ux-redesign/](ux-redesign/) — material for the AgoraX explainer video and interface redesign.
