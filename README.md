# Resonance Event Operations Platform

Internal platform for planning and running Resonance events: event workspaces,
chronological program schedules, live execution tracking and (in later phases)
file distribution and remote presentation control.

## Repository layout

```
apps/platform/      Next.js app: central platform, tablet coordinator UI and REST API
  src/app/          pages (coordinator UI) and app/api/** (REST endpoints)
  src/server/       auth, HTTP wrapper, domain services (framework-independent)
  src/db/           Drizzle schema + database connection
  drizzle/          SQL migrations (generated, committed)
  tests/            API/integration tests (run against in-memory PostgreSQL)
  scripts/          migrate, seed-admin, smoke test
apps/receiver/      Presentation receiver (presentation computer, Windows/macOS):
                    sync, LAN live-control server, fullscreen viewer, Electron shell
                    — see apps/receiver/README.md
packages/shared/    Domain vocabulary, validation schemas, schedule timing engine,
                    file types and the event manifest contract.
                    Shared by the platform, the coordinator app and the receiver.
docs/               Architecture decisions and project status
```

## Requirements

- Node.js 22+ (developed on 26) and pnpm 9
- **No database install needed for development.** Without `DATABASE_URL`, the
  platform runs an embedded PostgreSQL (PGlite) stored in `apps/platform/data/`.
- Production: PostgreSQL 14+ via `DATABASE_URL`.

## Getting started

```bash
pnpm install
cp apps/platform/.env.example apps/platform/.env      # edit ADMIN_* values

# create the first administrator (reads ADMIN_EMAIL / ADMIN_NAME / ADMIN_PASSWORD)
cd apps/platform && set -a && . ./.env && set +a && pnpm seed:admin && cd ../..

pnpm dev            # http://localhost:3000 (listens on all interfaces for tablets on the LAN)
```

Migrations are applied automatically on first database access
(`DB_AUTO_MIGRATE=false` to disable and run `pnpm db:migrate` explicitly).

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Development server |
| `pnpm build` / `pnpm --filter @resonance/platform start` | Production build / server |
| `pnpm test` | All unit + API tests (shared, platform, receiver) |
| `pnpm typecheck` | TypeScript checks for every package |
| `pnpm db:generate --name=<change>` | Generate a migration after editing `src/db/schema.ts` |
| `pnpm db:migrate` | Apply migrations |
| `pnpm seed:admin` | Create the initial admin (idempotent) |
| `pnpm receiver <command>` | Receiver CLI (`serve`, `sync`, `verify`, `pin`, …) |
| `pnpm receiver:app` | Receiver desktop app (Electron) |
| `BASE=… EMAIL=… PASSWORD=… apps/platform/scripts/smoke.sh` | End-to-end API + receiver smoke test against a running server |
| `BASE=… EMAIL=… PASSWORD=… [SHOTS=dir] pnpm --filter @resonance/platform exec tsx scripts/ui-check.ts` | Coordinator UI end-to-end check in Chrome (real receiver + display) |
| `BASE=… EMAIL=… PASSWORD=… [SHOTS=dir] pnpm --filter @resonance/platform exec tsx scripts/offline-check.ts` | Offline / recovery check in Chrome (network cut, reload, conflict, reconnect) — needs a production build |

## Using it from a tablet

Run the server on a machine on the venue/office network and open
`http://<machine-ip>:3000` on the tablet. Session cookies get the `Secure`
flag only over HTTPS, so plain-HTTP LAN access works (see `COOKIE_SECURE`).

To run the presentation computer's desktop app, see [docs/DESKTOP_APP.md](docs/DESKTOP_APP.md).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/STATUS.md](docs/STATUS.md).
