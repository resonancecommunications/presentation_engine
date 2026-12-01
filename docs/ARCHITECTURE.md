# Architecture

## Components

| Component | Status | Where |
| --- | --- | --- |
| Central platform (events, schedules, users, API) | Phase 1 built | `apps/platform` |
| Coordinator application (tablet UI) | Phase 1 built (online only) | `apps/platform/src/app` |
| File management (uploads, versions, manifest) | Phase 2 built | `apps/platform` |
| Presentation receiver | Sync, LAN control service, viewer, Electron shell built (Phase 3) | `apps/receiver` |
| Shared domain package | Built | `packages/shared` |

```
             ┌──────────────── cloud / office server ─────────────────┐
             │ Next.js platform: UI + REST API ── PostgreSQL ── files   │
             └───────▲───────────────────────────────────▲────────────┘
          HTTPS      │ planning, schedule,               │ HTTPS: manifest, files,
          (online)   │ files, status                     │ heartbeat, sync reports
                     │                                   │
   Tablet ───────────┘                     Presentation computer (Electron shell)
     │                                     ┌───────────────────────────────────┐
     │  http://<ip>:7420/control           │ receiver service (Node)           │
     └──── venue LAN, WebSocket ─────────► │  · LAN control server + pairing   │
           (works with no internet)        │  · sync scheduler                 │
                                           │  · local files (Resonance/Events) │
                                           │ display window ──► projector / LED│
                                           │ operator console (laptop screen)  │
                                           └───────────────────────────────────┘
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

### ADR-12 Live control is served by the receiver, not the cloud platform
A page loaded over HTTPS (the cloud platform) is not allowed to open a plain
`ws://` connection to a LAN address (mixed content), and LAN devices cannot get
publicly trusted certificates. So the receiver serves the live-control page at
`http://<receiver-ip>:7420/control`; the platform's Presentation tab shows the
receiver's status and links there. This also makes live control independent
of the internet. Tablets pair once with a 6-digit PIN shown on the
presentation computer (rate limited, 5 attempts/min/IP) and receive a
long-lived controller token (hash stored on the receiver). The display page
and local file URLs accept loopback connections only; WebSocket upgrades must
come from the receiver's own origin.

### ADR-13 Command protocol with acknowledgements
`packages/shared/src/protocol.ts`. Controllers send `{ type: "command", id,
command }`; the receiver validates, resolves `OPEN_FILE` to a **verified**
local copy (never an unsynced or damaged file), forwards it to the display and
acks only when the display reports the result — or fails with "No display
connected" / "Display did not respond" (8 s) / the renderer's message. Ack
results are cached per id, so a tablet that reconnects and retries never
executes a command twice. Holding-screen state lives on the receiver, so a
display that reloads restores it. The display reports content status
(page/pageCount, playback, position/duration, volume, zoom), which is
broadcast (throttled) to all controllers.

### ADR-14 Viewer = browser page with modular renderers
All content is displayed by a web page (per the "everything in the browser"
decision): `apps/receiver/web/display.ts` with one renderer per category behind
a common interface (`open / command / status / suspend / close`). Built with
esbuild into self-contained bundles (PDF.js included) so nothing loads from the
internet. Uploaded HTML runs in a sandboxed iframe with an opaque origin.
Coverage: PDF, PowerPoint (.pptx/.ppsx), images + slideshow, video, audio,
uploaded HTML, ZIP web packages and live links. PDF.js and the PowerPoint
renderer are code-split and loaded on first use.

### ADR-15 Electron shell for Windows and macOS
Electron provides display enumeration and placement, hot-plug events,
`powerSaveBlocker`, autoplay policy control and a Chromium that matches the
browser-based viewer — on both operating systems from one codebase. The shell
is thin (`apps/receiver/electron/main.ts`): it runs the same receiver service
in-process and opens two windows. The service also runs without Electron
(`serve`) for headless use and testing. Packaging into installers
(electron-builder, code signing) waits for Resonance's signing certificates
(Apple Developer ID, Windows code-signing).

### ADR-16 Devices are assigned to events
`event_devices` links presentation computers to events. Device tokens can read
manifests/files and post sync reports **only** for assigned events (403
otherwise); `GET /api/devices/me/events` drives the receiver's automatic sync.
Heartbeats (every 30 s and after each sync) carry the LAN control URLs, app
version and a status snapshot shown in the workspace; a device is "online" if
seen within 2 minutes.

### ADR-17 PowerPoint: in-browser rendering with @aiden0z/pptx-renderer
Decision (2026-11-14, with Resonance): every file is displayed in the browser;
animations and transitions are out of scope for now. Options evaluated:
server-side conversion (LibreOffice → PDF/images: heavy install, not
browser-native), `pptx-preview` (no public source), `pptx2html` (unmaintained
since 2022), and `@aiden0z/pptx-renderer` (Apache-2.0, actively maintained,
HTML/SVG output, visual-regression tested against PowerPoint, single-slide
`contain` mode, ZIP safety limits, external-media blocking). Chosen: the
latter. Configured with `externalMedia: "block"` (offline, no tracking),
`RECOMMENDED_ZIP_LIMITS`, and our bundled PDF.js for EMF fallback previews.
Legacy `.ppt`, Keynote and `.odp` are accepted as uploads but the display asks
for a `.pptx` re-save. Fidelity limits (unusual fonts, SmartArt without
previews, WordArt effects) should be checked with real Resonance decks.

### ADR-18 Web content: packages via injected helper, links via native view
- ZIP packages are extracted on the receiver only after checksum verification,
  atomically, with zip-slip and zip-bomb guards (≤10k entries, ≤2 GB
  expanded), into `web_content/.packages/<file>_v<n>/`; entry = `index.html`
  (root or single top folder) or the shallowest HTML file. Served at
  `/web/<event>/<file>/…` (loopback only) into an opaque-origin sandboxed iframe.
- Remote navigation for uploaded HTML/packages: the receiver injects
  `web-helper.js`; Next/Previous are delivered by `postMessage` and become
  ArrowRight/ArrowLeft key events (HTML5 decks such as reveal.js respond) plus
  a one-screen scroll on scrollable pages. Stop = reload the start page.
- Live links are stored as link files (content = the URL; Windows `.url`
  shortcuts accepted; only http/https), so versioning, checksums, sync and the
  manifest are unchanged. In the desktop app they open in an Electron
  `WebContentsView` over the display page — own session, permissions denied,
  pop-ups kept in place, hidden under the holding screen — which also shows
  sites that forbid framing and supports key-based remote navigation and zoom.
  In plain-browser mode they fall back to an iframe without remote navigation.
  Links need internet at the venue.

### ADR-19 Workspace remote control through a platform relay
The cloud workspace cannot open connections into the venue network, so the
receiver keeps one **outbound** long-poll to the platform
(`GET /api/devices/relay`, held up to 25 s). Commands from the workspace
(`POST /api/events/:id/devices/:deviceId/commands`) are delivered to it at
once, executed through the same hub as tablet commands (same validation,
verified-file resolution, acks, de-duplication) and the result is posted back
(`/api/devices/relay/results`); the coordinator's request waits for it (12 s).
Rules: only devices assigned to the event; `OPEN_FILE` only for the event's
own files; a command not executed in time is removed from the queue and
reported failed (never delivered late); only the addressed device can answer.
Maintenance tasks (`sync`, `verify`) use the same channel, de-duplicated, and
wait for disconnected receivers. The relay state is in memory (single platform
instance). When the internet drops, the workspace shows the venue-network
live-control link instead — that path never depends on the platform.
Receivers also send a heartbeat ~1.5 s after the screen state changes, so the
dashboard's "on screen" is near-live.

### ADR-20 Readiness check
`GET /api/events/:id/readiness` evaluates errors (block "ready") and warnings:
no device assigned · device offline · storage not writable / not enough space
for what is still to download · required file missing / outdated / corrupted
(warnings for unassigned files) · unsupported presentation formats · viewer not
running · needs a click for sound · no external display · live links need
internet · platform remote control unavailable. Inputs: heartbeats (now
including free/total disk space and writability) and sync reports. "Sync &
verify" queues relay tasks so each receiver re-downloads anything missing and
re-hashes every file; results flow back as sync reports. The tablet page has
an offline equivalent (`POST /api/events/:id/verify` on the receiver).

### ADR-21 Execution checklist
`checklist_items` per event, in three sections (before / during / after),
with who ticked what and when (also in the activity log). An empty event's
checklist starts from a **checklist template** chosen by type of event
(`checklist_templates`, edited on the Checklists page in the main nav; migration
0009 seeds `CHECKLIST_TEMPLATE_PRESETS` from shared). The items are copied, so
editing a template never changes events that already have a checklist. Items are
renamed by clicking their text; ticks update optimistically in the UI and the
progress shows as a ring before the page title.

### ADR-22 Offline coordinator app: outbox of timestamped operations
The coordinator app is an installable PWA (`app/manifest.ts`, `public/sw.js`).
The service worker caches only the app shell (hashed static assets
cache-first; pages and route payloads network-first with cache fallback) —
never API data. Data offline is the app's job:

- **Snapshots** (IndexedDB `kv`): every successful workspace / event-list load
  is saved; when the platform is unreachable the last snapshot is shown with
  an offline banner.
- **Outbox** (IndexedDB `outbox`): offline-capable changes — item status,
  item and event remarks, checklist ticks, event status — are recorded as
  operations `{opId, occurredAt, …}` and written to IndexedDB *before*
  anything else, so a reload, a closed tab or a crash loses nothing. The same
  path is used online, so behaviour is identical with and without a connection.
- **Projection**: the screen shows snapshot + pending ops
  (`projectOps` in shared), so the timeline, delays and "Now/Next" update
  immediately offline.
- **Sync** (`POST /api/sync/ops`): sent immediately, on the browser's
  `online` event and every 15 s, in batches. A 401 keeps the queue and asks
  the coordinator to sign in again.

Server rules (`services/sync.ts`): each opId is applied once (`sync_ops`
records the outcome); ops are applied in the order performed and **with the
time performed** — actual start/end times reflect the tap, not the sync;
status / checklist / event status are last-action-wins via
`status_changed_at` / `done_changed_at` (an older op is *superseded*); an op
whose transition is no longer valid is *rejected* with the reason; remarks are
**never overwritten** — when the text changed elsewhere since the coordinator
started editing, both versions are kept with an attribution line in the
tablet's local time (*merged*). Auto-completion of the running item never ends
an item started after the offline action. Tablet clocks more than 5 minutes
in the future are clamped to server time. Every outcome other than applied is
shown to the coordinator as a notice.

Online-only by design: schedule structure (add/move/delete items, times),
uploads, assignments, readiness and platform relay control. Offline, the
screen is controlled through the receiver's live-control page on the venue
network.

## Data model

- `users` — email (unique, lower-cased), name, scrypt hash, role, is_active, photo (file storage key, resized to 256px in the browser)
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
- `event_devices` — presentation computers assigned to each event
- `checklist_items` — per-event execution checklist (section, done by/at, done_changed_at)
- `checklist_templates` — checklists by type of event (name, description, items as JSON, picture: built-in `art` or an uploaded image), copied into events
- `sync_ops` — applied offline operations: opId (idempotency), who, kind, payload, occurred/received, result
- `program_items.status_changed_at`, `events.status_changed_at` — when the current status was set (sync ordering)

## REST API

All endpoints are JSON; errors are `{ error: { code, message, details? } }`.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/auth/login` · `/api/auth/logout` · `/api/auth/password` | |
| GET | `/api/auth/me` | |
| GET / POST | `/api/users` | list: any user · create: admin |
| PATCH / DELETE | `/api/users/:id` | admin: edit name, email, role, activation · delete (not yourself, not the last active admin) |
| PUT | `/api/users/:id/password` | admin: set a user's password (they are signed out everywhere) |
| GET / PUT / DELETE | `/api/users/:id/photo` | photo (any member) · set: image body, admin · remove: admin |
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
| PATCH / DELETE | `/api/devices/:id` | `{ revoked: true }` (admin) · delete (admin; revoked first, so the app clears its files) |
| GET / PUT | `/api/events/:id/devices` | assigned presentation computers (with online status) |
| GET | `/api/devices/me` | device only |
| GET | `/api/devices/me/events` | device only: assigned events |
| POST | `/api/devices/heartbeat` | device only |
| POST | `/api/devices/sync-report` | device only |
| GET / POST | `/api/events/:id/checklist` | list · add |
| PATCH / DELETE | `/api/events/:id/checklist/:itemId` | tick / rename / move · remove |
| POST | `/api/events/:id/checklist/defaults` | add starter checklist (`{templateId}`; general list without) |
| GET / POST | `/api/checklist-templates` | checklist templates · create |
| GET / PUT / DELETE | `/api/checklist-templates/:id` | one template · replace · delete |
| GET / PUT | `/api/checklist-templates/:id/image` | the uploaded image · change the picture: `{ art }` (built-in illustration, null = from the name) or an image body |
| GET | `/api/events/:id/readiness` | readiness report |
| POST | `/api/events/:id/readiness/verify` | queue sync + verify on assigned receivers |
| POST | `/api/events/:id/devices/:deviceId/commands` | relayed presentation command → receiver ack |
| GET | `/api/devices/relay` | device only: long-poll for commands/tasks |
| POST | `/api/devices/relay/results` | device only |
| POST | `/api/sync/ops` | apply a batch of (offline) coordinator operations; per-op results |
| GET | `/api/health` | |

### ADR-23 Stage timer owned by the receiver
The countdown timer is a `TIMER` command (`SET`, `START`, `PAUSE`, `RESET`,
`ADJUST`, `SHOW`, `HIDE`, `UPDATE`) applied by the receiver hub with the pure
reducer `applyTimer` (`packages/shared/src/timer.ts`). It is acknowledged
by the receiver, not by the display, so it works while the display reconnects.
A running timer is stored as the receiver-clock time it reaches zero
(`endsAt`). Nothing is broadcast every second: the display (same computer)
and controllers compute the remaining time locally. Controllers correct for
clock differences with the `serverTime` field on `welcome` / `state`
messages. The display gets changes as `{ type: "timer" }` messages, and on
reconnect from `welcome`. The timer is part of the heartbeat snapshot for the
platform's Live tab. Being in receiver memory, it resets on restart.

### ADR-24 Shared design system (`packages/ui`)
Both interfaces use one design system, `@resonance/ui`: tokens
(`tokens.css`), base components as plain CSS classes (`base.css`: buttons,
badges, alerts, cards, segmented controls, menus, dialogs, toasts), and the
Resonance brand fonts (`fonts.css`: Bricolage Grotesque for headings and the
timer, IBM Plex Sans for interface text). Plain CSS classes work for both the
React admin portal and the plain-TypeScript control page. Brand teal
`#01d2b2` is a fill with dark ink text (white on teal fails contrast); teal
text on light surfaces uses `--accent-text`. Every portal is light by default
(`:root`); the tablet control and operator console add `theme-dark` when a
device chooses Dark (or Auto on a dark device); the
projector screens use the brand's deep green. Fonts and icons (Lucide:
`lucide-react` in the platform, `lucide` in the receiver) are bundled — the
receiver's web build bundles `styles.css` with esbuild and serves the font
files from `/assets/fonts/` — so nothing is fetched from the internet at a
venue. Ethiopic fallbacks in the font stack cover Amharic titles.

### ADR-25 Removing a completed event's files from a presentation computer
Receivers keep every synced event (offline first) and never delete one on
their own. The operator may delete a local copy from the desktop app
(operator console, loopback only: `POST /api/events/:id/purge`) once the
platform says the event is `completed` or `archived`
(`PURGEABLE_EVENT_STATUSES`). The receiver confirms the status online at that
moment (`GET /api/devices/me/events/:id`, which answers for events the device
is assigned to — archived included — or holds files from), refuses while a
file of the event is on screen, deletes the event folder, records it in
`purged.json`, and reports the files as `missing`. Sync skips a purged event
while it stays completed/archived and downloads it again if it is reopened.
Any user who can complete an event on the platform enables this.

### ADR-26 One process per embedded database
PGlite is single-process: two processes opening the same directory corrupt
it (this happened in development with a seed script or second dev server
running alongside the dev server). `connect()` claims `<PGLITE_DIR>.lock`
(pid + start time) and refuses with a clear message while a running process
holds it; a lock left by a dead process is taken over; the lock is released
on exit. Production with `DATABASE_URL` (PostgreSQL) is unaffected.

### ADR-27 Event report: computed timings, stored notes and photos, PDF by print
The report's figures (planned vs actual per item, start delay, overrun,
on-time share, checklist) are computed in the browser from the workspace with
the shared timeline (`apps/platform/src/lib/report.ts`), so they always match
the Live tab and need no extra storage. Only what people add is stored:
`report_notes` (one per event day "YYYY-MM-DD", or "" for the whole event)
and `report_photos` (JPEG/PNG/WebP up to 20 MB, sniffed by content, in the
same `FileStorage` under `reports/<event>/<photo>`, served inline in a CSP
sandbox). Days are calendar days in the browser's time zone. The PDF is the
print stylesheet of `/events/:id/report/print` ("Save as PDF"): no server-side
PDF engine to install. Editable until the event is archived.

### ADR-28 Several screens with independent content
Each presentation screen is a display page with a `screen` id (the OS display
id; `"main"` in plain-browser mode), one Electron window per external display.
The hub keeps a socket and a `ScreenState` per screen (current content,
holding screen, fit, label, number) in `state.screens`, numbered in the order
the shell reports them (left to right). Every command may carry `screen`;
without one it goes to the main screen (the first connected), and the old
single-screen fields (`display`, `current`, `holding`) mirror the main screen,
so single-screen clients and older platform builds keep working. Pending acks
are per screen: a screen that disconnects fails only its own commands. The
timer is shared but shown per screen (`timer.screens`). Labels and fit modes
(contain / cover / stretch for LED walls and odd shapes) are operator settings
in `.receiver/screens.json`; displays apply them as `body[data-fit]`
(object-fit for images and video; scale for PDF and PowerPoint). The
heartbeat sends a compact `screens` list for the platform's Live tab.

### ADR-29 Only an administrator unpairs a tablet

Tablets cannot unpair themselves (no button on live control). The receiver
reports its paired tablets (id, name, date; never token material) with its
heartbeat; **Admin → Presentation computers** lists them, and **Unpair**
sends an `unpair` message down the relay. The receiver revokes the token and
closes that tablet's connection with code 4003, so it shows the pairing screen
with a notice. Unpairing needs the computer online; offline,
`pin --reset` on the computer revokes every tablet. The operator console's
token is re-issued at each start (only the latest is kept) and is not listed
for unpairing.

### ADR-30 Joining an event from the desktop app (event PIN, local-network discovery)

Presentation computers no longer need a token typed in a terminal.

- **Opening joining:** an administrator opens joining for an event, which
  creates a 6-digit PIN (`events.join_pin`). It is stored readable because the
  administrator reads it out. Only administrators get the PIN from the API.
- **Discovery:** the platform announces itself on the local network with mDNS
  (`_rcs-platform._tcp`, `bonjour-service`, from `instrumentation.ts`). The
  desktop app browses for it, and also asks the built-in online address and any
  address typed in.
- **Joining:** each platform found answers `GET /api/join/events` (title, date,
  venue; nothing else) for events open for joining. `POST /api/join` with the
  right PIN creates the computer's device, or reuses it when the app sends its
  existing token. It assigns the device to that event only and removes it from
  others (one event at a time, a decision). The token goes back to the
  receiver once and is saved in its config. The receiver connects without
  restarting: the scheduler gets a new client and a new relay starts.
- **Where:** the join endpoints on the receiver are loopback-only (operator
  console), so a tablet cannot move the computer to another event.
- **Guessing the PIN:** 5 tries per minute per address and event. Joining
  closes after 20 wrong PINs until the administrator makes a new PIN. It also
  closes automatically 12 hours after the event ends and when the event is
  completed.
- **Exposure:** the public list shows titles only while joining is open.
- **Kept:** manual registration plus `configure` stays for headless setups.

### ADR-31 Revoking a presentation computer removes its files

Revoking used to block only platform requests. The receiver read the refusal as
"offline" and kept presenting its local copy. Now:

- **Detection:** a 401 with code `invalid_device_token` on any device request
  (sync, heartbeat, relay poll) means revoked. Nothing else does: being offline,
  timeouts and 5xx keep the offline-first behaviour and the local files.
- **On the receiver:** it stops the relay and the scheduler, closes what is on
  every screen, deletes `Events/` and `purged.json`, unpairs every tablet (new
  pairing PIN; the operator console stays), and rewrites the config file with
  only `dataDir`. `receiver.removed` is set, so the operator console shows
  "Join an event" with a notice. A refusal from a connection already replaced
  by a newer join is ignored.
- **On the platform:** the device's waiting relay poll is released, so an
  online computer learns within seconds. Every event it was in that has joining
  open gets a new PIN (logged), so the old PIN cannot bring it back. To rejoin,
  it finds the event on the network and is given the new PIN. It registers as a
  new device.
- **Limit:** a computer revoked while offline keeps its files until it next
  reaches the platform.

### ADR-32 Live control from the workspace: open here or share by QR

The Presentation tab's plain link to the control page is replaced by two
actions. Both go through the relay (`pair_link` message), so the computer must
be connected to the platform; without it the plain addresses are still shown.

- **Open live control:** `POST /api/events/:id/devices/:deviceId/live-control`
  `{mode: "open", browserId}`. The platform checks event access (same rule as
  workspace commands), then the receiver issues a controller token for
  "<name> · browser". The browser opens `…/control#paired=<token>`: a fragment,
  so it never reaches a server log. `#paired` makes a tablet-like controller,
  never the operator console (`#token`). `browserId` is a random id kept in
  the browser's localStorage, stored on the receiver only as a hash, so
  opening again replaces that browser's pairing. Logged as
  `presentation.browser_paired`.
- **Share to device:** `{mode: "share"}` returns the receiver's current PIN and
  `…/control#pin=<pin>` links. The QR code is drawn in the browser with
  `qrcode`, the same one-tap pairing as the desktop app's QR code. No token is
  issued.
- **Addresses:** only http(s) control URLs from the receiver are passed on.

### ADR-33 Viewer role, per event, joined by QR code

People who follow an event without running it (clients, speakers, crew)
get a **viewer** account.

- **Default deny:** in `route()`, the `user` level (and `user_or_device`)
  refuses viewers, so every existing staff route stays closed to them without
  being edited one by one. A new `member` level admits any signed-in person;
  those handlers call `assertEventAccess`: staff see every event, viewers need
  an `event_members` row with `access = 'viewer'` (404 otherwise, so events
  cannot be probed).
- **What viewers get:** the event list filtered to their events, and a trimmed
  workspace (`getViewerWorkspace`): event, program with live timing and
  contacts. No files, presentation computers, checklist, remarks or join PIN.
  They read and post updates (ADR-34).
- **Joining:** an administrator opens a viewer invite on the event
  (`events.viewer_invite`, 24 random bytes, base64url, stored readable like the
  join PIN, because the admin shows it again). The QR code encodes
  `<origin>/v/<code>`. That public page shows the event's title, date and venue
  and offers **sign up** (creates a viewer account, joins, signs in) or, when
  signed in, **join**. Staff who scan it only get a notification preference row
  (`access = 'staff'`). New code and Close make old codes stop working.
  Sign-ups and lookups are rate limited.
- **Contacts** (`event_contacts`) are typed in by staff (name, role,
  organization, phone, email, notes; ordered). They are part of the staff
  workspace, so of the offline snapshot too.

### ADR-34 Event updates and Web Push

- **Feed:** `event_updates`. Anyone on the event posts, viewers included (10 a
  minute each). Staff can mark one **important**: everyone sees it as a
  banner until they dismiss it on their device. Authors and staff remove posts
  (soft delete). Clients poll with the workspace (10 s); the unread count and
  dismissals are per device (localStorage).
- **Push:** `web-push`, VAPID keys from `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`
  / `VAPID_SUBJECT`. In development missing keys are generated once into
  `data/vapid.json`. In production missing keys turn push off and the feed
  still works. Browsers subscribe after "Notify me on this device"
  (`push_subscriptions`, one per browser). A post notifies the event's members
  whose `notify` is on, plus its coordinator unless they turned it off, never
  the author. Delivery is fire-and-forget; 404/410 answers delete the
  subscription. The service worker shows the notification and opens the
  event's Updates tab. On iPhone/iPad this needs the app on the Home Screen
  (iOS 16.4+).

### ADR-35 Transition video between program items

- **Scope:** each event has its own video (`transition_videos.event_id`),
  uploaded by an administrator on the event's Files page. There is no global
  default (removed in migration 0008: events that used it switch to their own
  video if they have one, otherwise off). `events.transition_mode` is `custom`
  (play it) or `off`; uploading sets `custom`, removing sets `off`, and
  `custom` needs a video. MP4, MOV or WebM, up to 200 MB, validated like
  uploads.
- **Delivery:** the manifest gets an optional `transition` (id, type, size,
  SHA-256, URL). It is part of the revision, so replacing it re-syncs
  computers, and older receivers ignore it. A computer may download it only
  when it is the video of an event it is assigned to. The receiver stores it as
  `Events/<id>/_transition/<sha256>.<ext>` after checking the checksum. It is
  not needed for readiness.
- **Trigger:** the hub remembers the program item each screen last showed. An
  `OPEN_FILE` with a different `itemId` carries `transition` to that screen's
  display. Same item, no item (opened from the file list) or no local copy: no
  transition.
- **Display:** the video plays above everything (muted if sound is blocked)
  while the next file opens underneath without autoplay. When it ends, the
  file starts if autoplay was asked. Any other command cuts it short, and a
  60-second safety stops a stuck video. Screens report `transitioning`, shown
  in live control and on the Live tab.

### ADR-36 Leaving an event, and removing a computer from one

- **Leave (desktop app):** `POST /api/join/leave` on the receiver (operator
  console only) calls `POST /api/devices/me/leave {eventId}` for the joined
  event (or, for a computer staff assigned, every assigned event). The
  computer stays registered, and the token is kept for the next join. Leaving
  needs the platform; offline, it is refused, and nothing is deleted.
- **Remove (workspace):** `DELETE /api/events/:id/devices/:deviceId` (staff,
  like assignment), and unticking in the assignment editor. The platform sends
  the removed computer a `sync` relay task. Logged as `device.removed` or
  `device.left`.
- **Local files (a decision):** every sync now tidies up. A local event that is
  no longer assigned is closed on screen and its folder is deleted, unless the
  platform reports it archived (the operator purges those, as before).
  `GET /api/devices/me/events/:id` answers 403 when the event exists but the
  computer is not on it (delete), and 404 when there is no such event (kept:
  nothing is deleted on an answer the platform cannot confirm). This also applies when
  the computer joins another event: the previous event's files are deleted.
  This changes ADR-30, where they stayed until purged. When the joined event
  is gone, `joinedEvent` is cleared in state and config. `assignedEvents` = 0
  makes the operator console show "Join an event".

