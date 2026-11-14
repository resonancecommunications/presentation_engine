# Architecture

## Components

| Component | Status | Where |
| --- | --- | --- |
| Central platform (events, schedules, users, API) | Phase 1 built | `apps/platform` |
| Coordinator application (tablet UI) | Phase 1 built (online only) | `apps/platform/src/app` |
| Presentation receiver | Not started (Phase 3) | will be `apps/receiver` |
| Shared domain package | Built | `packages/shared` |

```
             ┌──────────────── cloud / office server ────────────────┐
             │ Next.js platform: UI + REST API ── PostgreSQL           │
             └───────────────▲──────────────────────────▲─────────────┘
                     HTTPS   │ (online prep + sync)      │ HTTPS (file download, device reg.)
                             │                           │
   Tablet (coordinator PWA) ─┴── venue LAN WebSocket ──► Presentation receiver ─► projector
          [Phase 6: offline]        [Phase 3]               [Phase 3–4]
```

The receiver will be deployed independently of the platform. During an event
the tablet talks to the receiver directly over the LAN, so live presentation
control never depends on the internet.

## Decisions

### ADR-1 Monorepo with a shared domain package
pnpm workspaces. `packages/shared` holds status enums and transition rules,
zod input schemas and the schedule timing engine. The receiver (Phase 3) will
import the same package for the command protocol and manifest types, so the
tablet and receiver cannot drift apart. The package ships TypeScript source;
Next.js transpiles it (`transpilePackages`).

### ADR-2 Next.js for platform, coordinator UI and REST API
One deployable for Phase 1. Route handlers in `src/app/api/**` are thin: they
validate input and call services in `src/server/services/*`, which take a
database handle and know nothing about HTTP. That keeps business logic
testable and portable (e.g. if the API later moves to a standalone server).

The coordinator UI is client-rendered and talks only to the REST API, rather
than using server components/actions. This is deliberate: Phase 6 turns the
coordinator app into an offline PWA, which needs a plain API it can queue
requests against.

### ADR-3 PostgreSQL via Drizzle ORM; PGlite for development and tests
- Production: PostgreSQL through `pg` when `DATABASE_URL` is set.
- Development/tests: PGlite (real PostgreSQL compiled to WASM, in-process). No
  Docker or local Postgres install was available, and this keeps setup to
  `pnpm install`. Same SQL dialect and **the same migration files** for both.
- Every test file gets a fresh in-memory database with migrations applied, so
  the migrations themselves are tested on every run.
- Migrations: `drizzle-kit generate` writes SQL to `apps/platform/drizzle/`
  (committed); they are applied by the Drizzle migrator, automatically on
  first DB access unless `DB_AUTO_MIGRATE=false`.

### ADR-4 Authentication: built-in, session-based
- Passwords: Node `crypto.scrypt` (N=16384, r=8, p=1), parameters stored
  with the hash so they can be raised later. No native dependencies.
- Sessions: random 256-bit token in an `HttpOnly; SameSite=Lax` cookie; only
  its SHA-256 is stored (`sessions` table), so a DB leak does not leak live
  sessions. 30-day sliding expiry (tablets should stay signed in across an
  event day). Deactivating a user or changing a password revokes sessions.
- CSRF: SameSite cookies + JSON-only mutation endpoints + an Origin check on
  every non-GET request.
- `Secure` cookie flag follows the request protocol, because coordinators
  may reach the platform over plain HTTP on a venue LAN.
- Login is rate limited (10 attempts / 15 min per IP+email, in memory).
- Roles: `admin` (user management) and `coordinator`. All event operations are
  open to both in the MVP. The receiver will authenticate as a registered
  **device** with its own credential, not as a user (Phase 3).

### ADR-5 Concurrency: optimistic versions for edits, last-write-wins for live status
`events` and `program_items` carry a `version` column. Edits (PATCH) must send
the version they were based on; a mismatch returns `409` with the current
record. Live status changes (Start / Complete / Skip…) are not version checked:
during an event the latest tap must win immediately, and every change is in
the append-only `event_activity` log. The same version column is the basis for
Phase 6 sync conflict detection.

### ADR-6 Schedule semantics
- Items are ordered by `display_order`. New items are inserted chronologically
  by planned start; manual reordering is kept.
- Status transitions are defined in `packages/shared/src/domain.ts`, with
  undo paths (Reset, Reopen) because live operation produces mis-taps.
- Starting an item stamps `actual_start`; completing stamps `actual_end`.
  By default starting an item auto-completes whichever item is running
  ("advance to next"). Starting the first item of a `Ready` event takes the
  event `Live` automatically.
- Timing (`computeTimeline`) is a pure function used by the server and the
  tablet. Delay propagates: a not-started item is projected at
  max(planned start, previous item's projected end, now). Skipped items take no
  time. The tablet recomputes every 15 s using the server clock offset, and
  polls the server every 10 s to pick up changes from other devices (to be
  replaced by push updates once the LAN channel exists).
- Times are stored as `timestamptz` and shown in the device's local time zone.

### ADR-7 Event lifecycle
`draft → in_preparation → ready → live → completed → archived`, with backward
moves for corrections (see `EVENT_STATUS_TRANSITIONS`). Archived events are
read-only. Only drafts can be deleted; everything else is archived to keep
historical records.

## Data model (Phase 1)

- `users` — email (unique, lower-cased), name, scrypt hash, role, is_active
- `sessions` — sha256(token), user, expiry, last seen
- `events` — title, description, venue, starts_at/ends_at, status, coordinator,
  remarks, went_live_at, completed_at, version
- `program_items` — event, title, description, planned_start, duration,
  status, actual_start/actual_end, remarks, display_order, version
- `event_activity` — append-only history: who did what, when, with details

## REST API (Phase 1)

All endpoints are JSON; errors are `{ error: { code, message, details? } }`.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/auth/login` · `/api/auth/logout` · `/api/auth/password` | |
| GET | `/api/auth/me` | |
| GET / POST | `/api/users` | list: any user · create: admin |
| PATCH | `/api/users/:id` | admin: activate/deactivate |
| GET / POST | `/api/events` | `?status=` `?includeArchived=true` |
| GET / PATCH / DELETE | `/api/events/:id` | GET returns workspace (event + items + timeline) |
| POST | `/api/events/:id/status` | lifecycle transition |
| GET | `/api/events/:id/activity` | history |
| GET / POST | `/api/events/:id/items` | |
| PUT | `/api/events/:id/items/order` | full ordered id list |
| PATCH / DELETE | `/api/events/:id/items/:itemId` | |
| POST | `/api/events/:id/items/:itemId/status` | `{ status, completePrevious? }` |
| GET | `/api/health` | |
