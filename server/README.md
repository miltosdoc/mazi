# server/

The API, the background jobs and the live notification streams, in one Node process.

| Folder | What belongs there |
|---|---|
| `routers/` | HTTP: parse, authorise, call the domain, shape the answer. One file per domain. |
| `storage/` | Database access. One module per domain; routers call these, not the database. |
| `utils/` | Domain logic, the job queue, notifications, AI clients, start-up and shutdown. |
| `voting/` | The ballot box behind the `VotingBackend` interface. |
| `economy/` | Participation points. |
| `stats/` | Weighting for the polling panel. |

`index.ts` starts the process, `routes.ts` registers the routers, `auth.ts` holds sign-in and sessions, `db.ts` the connection pools, `config.ts` the start-up checks.

- How the layers fit and which rules are enforced: [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)
- Every endpoint: [../docs/API.md](../docs/API.md)
- Running it: [../docs/RUNNING.md](../docs/RUNNING.md)
