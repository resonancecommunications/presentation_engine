# Architecture

## Components

| Component | Status | Where |
| --- | --- | --- |
| Central platform (events, schedules, users, API) | Phase 1 built | `apps/platform` |
| Coordinator application (tablet UI) | Phase 1 built (online only) | `apps/platform/src/app` |
| File management (uploads, versions, manifest) | Phase 2 built | `apps/platform` |
| Presentation receiver | File sync + offline verification built; viewer/LAN control Phase 3 | `apps/receiver` |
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

### ADR-8 File uploads are raw streamed bodies, not multipart
The browser sends the `File` as the request body (`?filename=` in the query).
The server writes it to a temp file while computing SHA-256 and enforcing the
size limit (`MAX_UPLOAD_BYTES`, default 4 GiB), then validates the type and
moves it into place inside the DB transaction. No multipart parser dependency,
and memory stays flat: a 1 GB upload measured ~2 s on localhost with server
RSS peaking at ~216 MB.

Type validation = extension allow-list (`FILE_TYPES` in shared) **and**
magic-byte check of the first 4 KB (e.g. a renamed `.exe` → 415).

Downloads support single byte ranges (video seeking, resumable receiver
downloads), use the SHA-256 as ETag, and are always served as attachments with
`Content-Security-Policy: sandbox` so uploaded HTML/SVG cannot execute on the
platform origin.

### ADR-9 Logical files with immutable versions
`event_files` is the logical file (name, category, current version);
`file_versions` holds immutable content records (original name, MIME, size,
SHA-256, storage key `events/<eventId>/<fileId>/v<n>`). Program items link to
the logical file (`program_item_files`, ordered), so uploading a new version
updates every item using it. A new version must be the same category, and an
upload identical to the current version is rejected (409). Old versions remain
downloadable. Storage is behind a `FileStorage` interface; only the local
filesystem backend exists — cloud object-storage backup is still to do.

### ADR-10 Devices and the event manifest
Presentation computers authenticate with a device token (`Bearer rdev_…`,
stored as SHA-256, revocable, shown once at registration by an admin). Device
tokens are accepted only on receiver endpoints (manifest, file content, sync
report); coordinator endpoints reject them.

`GET /api/events/:id/manifest` lists the event, program items with their file
ids, and the current version of every event file (size, SHA-256, required =
assigned to an item). `revision` is a hash of files + program structure,
excluding live statuses, so it only changes when re-sync is needed.

### ADR-11 Receiver synchronisation
`apps/receiver` is a standalone Node package (no dependency on the platform
code, only on `packages/shared`). Sync: fetch manifest (if this fails nothing
local changes) → for each file skip if size + checksum match (or untouched
since the last verification) → otherwise download to `<file>.partial`,
resume with `Range` after interruptions, verify SHA-256, rename into place →
delete outdated receiver-managed files (never operator-placed files) → write
`manifest.json` atomically → report per-file status to the platform. `verify`
re-hashes everything offline and decides READY when every required file is
present and intact. This is the base of the Phase 5 readiness check.

## Data model

- `users` — email (unique, lower-cased), name, scrypt hash, role, is_active
- `sessions` — sha256(token), user, expiry, last seen
- `events` — title, description, venue, starts_at/ends_at, status, coordinator,
  remarks, went_live_at, completed_at, version
- `program_items` — event, title, description, planned_start, duration,
  status, actual_start/actual_end, remarks, display_order, version
- `event_activity` — append-only history: who did what, when, with details
- `event_files` — logical file per event: display name, category, current version
- `file_versions` — immutable versions: original name, MIME, size, SHA-256, storage key
- `program_item_files` — ordered item ↔ file assignments
- `devices` — registered presentation computers (token hash, last seen, revoked)
- `device_file_status` — latest reported state of each file on each device

## REST API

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
| GET / POST | `/api/events/:id/files` | POST body = raw file, `?filename=` |
| GET / PATCH / DELETE | `/api/files/:fileId` | detail with versions · rename · delete |
| POST | `/api/files/:fileId/versions` | new version (raw body, `?filename=`) |
| GET | `/api/files/:fileId/content` | `?version=`; Range + ETag · user **or device** |
| PUT | `/api/events/:id/items/:itemId/files` | ordered `{ fileIds }` |
| GET | `/api/events/:id/manifest` | user **or device** |
| GET / POST | `/api/devices` | list · register (admin, returns token once) |
| PATCH | `/api/devices/:id` | `{ revoked: true }` (admin) |
| GET | `/api/devices/me` | device only |
| POST | `/api/devices/sync-report` | device only |
| GET | `/api/health` | |
