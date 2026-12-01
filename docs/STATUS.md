# Project status

_Last updated: 2026-11-14 (session 6)_

## Decisions on record

| Date | Decision |
| --- | --- |
| 2026-11-14 | Devices are assigned to events; upload limit stays 4 GB |
| 2026-11-14 | Receiver targets both Windows and macOS (Electron shell) |
| 2026-11-14 | All content rendered in the browser; PowerPoint via a web renderer, no animations/transitions for now |
| 2026-11-14 | Live control is served by the receiver on the LAN (`http://<ip>:7420`), linked from the platform |
| 2026-11-14 | Resonance provides a dedicated router / venue network for live control |
| 2026-11-14 | Offline item-status recording waits for Phase 6 (no interim receiver-based path) |
| 2026-11-14 | Resonance will obtain code-signing certificates (Apple Developer ID, Windows) for installers |
| 2026-11-14 | Starting items in a Draft / In-preparation event does not change its status; the Live dashboard warns instead |

## Completed

### Phase 1 — Foundation
- [x] Monorepo (pnpm): `apps/platform`, `apps/receiver`, `packages/shared`
- [x] PostgreSQL schema + migrations; embedded PGlite for dev/tests, `DATABASE_URL` for production
- [x] Authentication: scrypt passwords, hashed DB sessions, rate limiting, Origin check,
      password change, admin/coordinator roles; user management
- [x] Events: CRUD, lifecycle, optimistic concurrency, archive = read-only, activity history
- [x] Schedule: chronological insert, edit, delete, reorder, remarks, time corrections
- [x] Live execution: start/complete/skip/delay/reset/reopen, auto-advance, auto-live
- [x] Timing engine: variances, delay propagation, projected end, overrun/late detection
- [x] Tablet-first UI: events, workspace (live summary, program, details, activity), users, account

### Phase 2 — File management
- [x] Streamed uploads (multi-GB, flat memory), SHA-256 on ingest, size limit
- [x] Validation: extension allow-list + magic-byte content check; 6 categories
      (presentation, video, image, audio, document, web content)
- [x] Logical files with immutable version history; new-version upload; duplicate and
      wrong-kind version rejected; old versions downloadable
- [x] Program item ↔ file assignments (ordered), shown on the program
- [x] Downloads with Range/ETag, sandboxed attachment headers
- [x] Event manifest with content revision
- [x] Device registration (admin), device tokens, revoke; device-only endpoints
- [x] Revoked computer deletes its event files, unpairs its tablets and returns to
      "Join an event"; its events get a new join PIN
- [x] Receiver sync CLI: event-specific folder layout, resumable downloads, checksum
      verification, outdated-version cleanup, atomic `manifest.json`, offline `verify`
      (READY / NOT READY), per-file sync status reported to the platform
- [x] UI: Files tab (drag-and-drop, progress, versions, rename, delete, per-device sync
      badges), file assignment in the item editor, Devices admin page

### Phase 3 — Presentation receiver
- [x] Devices assigned to events; device access restricted to assigned events
- [x] Receiver service (`serve`): auto-sync of assigned events (5 min), heartbeat (30 s + after sync)
- [x] LAN control server: PIN pairing, controller tokens, loopback-only display and files,
      origin-checked WebSocket
- [x] Command protocol with acks, timeouts, retry de-duplication, receiver-held holding state
- [x] Fullscreen viewer with renderers: PDF (PDF.js, page nav, zoom/fit), images (zoom,
      slideshow over the item's images), video & audio (play/pause/resume/stop/seek/volume,
      ±10 s), uploaded HTML (sandboxed); idle and holding screens; audio continues under holding
- [x] Tablet live-control app (served by the receiver): status, program with files,
      transport controls, seek/volume, zoom, holding screen, reconnect + retry
- [x] Electron shell (Windows/macOS): presentation window on the external display,
      hot-plug, operator console with PIN, display-sleep blocking, autoplay
- [x] Platform Presentation tab: assignment, online/readiness/display/now-showing, live-control link

### Phase 4 — Presentation engine
- [x] PowerPoint (.pptx/.ppsx) rendered in the browser: one slide fit to screen, next/previous/
      go-to-slide, zoom; legacy .ppt/.key/.odp get a clear "re-save as .pptx" message
- [x] ZIP web packages: verified-then-extracted with zip-slip/zip-bomb guards, served sandboxed,
      remote Next/Previous via injected helper (arrow keys + scroll), reload to start
- [x] Uploaded single HTML pages get the same remote navigation
- [x] Live web links: platform "Add web link" / "Change URL" (versioned link files, .url shortcuts
      accepted); desktop app shows them in a native browser view with remote keys, zoom, reload,
      hidden under the holding screen; plain-browser fallback without remote navigation
- [x] Heavy renderers code-split (display loads fast; PDF.js / PowerPoint on demand)

### Phase 5 — Event execution
- [x] Live dashboard (default tab when an event is Ready/Live): current item with timing,
      remarks and its files; "Complete & start next" (optionally shows the next item's first
      file automatically); next item; planned-vs-actual timeline with now-line
- [x] Remote presentation control from the workspace via the platform relay: show any item file,
      transport adapted to the content (slides / media / images / web), holding screen,
      near-live "on screen"; falls back to the venue live-control link when not connected
- [x] Pre-event readiness check (platform) with "Sync & verify files" on presentation computers;
      offline readiness check on the tablet live-control page
- [x] Receivers report disk space / writability; heartbeat on screen changes
- [x] Execution checklist (before/during/after), starter checklist by type of event, attribution
- [x] Main-nav pages share the sticky title bar (PageHeader); Users: Add user in a side drawer with a photo,
      options menu per user (edit, deactivate/reactivate, delete)
- [x] Checklists page: editable checklist templates by type of event (8 premade); click-to-edit items,
      progress ring in the title bar
- [x] Activity history covers checklist, verification requests and presentation commands

### Phase 6 — Offline and synchronisation
- [x] Installable PWA; service worker caches the app shell so the workspace opens and reloads offline
- [x] Workspace and event-list snapshots on the device (IndexedDB); offline banner
- [x] Outbox of timestamped operations for item status, remarks (item + event), checklist ticks and
      event status — persisted before anything else, applied locally at once, synced automatically
- [x] Server sync with idempotency, original action times, last-action-wins, rejection reasons and
      never-lose remarks merging (local-time attribution); results shown as notices
- [x] Connection/sync badge in the header ("Offline · N changes waiting", "All changes saved")
- [x] Online-only actions clearly locked while offline (schedule structure, uploads, assignments, relay)

### People, updates and transitions
- [x] Event contacts with roles (People tab; tap to call or email; in the offline snapshot)
- [x] Viewer role per event: joins by the administrator's QR code (sign up or sign in), sees the
      program with live timing, contacts and updates only; every staff route refuses viewers
- [x] Updates feed per event (everyone posts, staff mark important → banner), unread badge,
      Web Push notifications per device and per event
- [x] Page actions in the title bar (Upload files, Add item, Save changes, Add starter checklist,
      Download PDF, Assign computer, Add contact); Files takes dropped files anywhere on the page
- [x] Program items: Add file menu on each item (event files, Add web link…, Upload a file…) and
      removable file chips; web links are added there, not on Files; Reopen and Reset removed
- [x] Running the program (start, complete, delay, skip) is for coordinators only: administrators
      don't see those controls, and the platform refuses them (also through offline sync)
- [x] Event workspace: one event side nav (event name and status, then Pre-event — checklist, files,
      details — Live, Post-event — report, activity — as the big entries, and the event's Presentation,
      Devices, People, Updates, Status); Devices holds joining and each computer's status and live control;
      status changes are on the Status page; the main nav collapses to icons inside an event; the page title is the
      view; the stat bar is on Live only; Live puts the program beside the screen and controls
- [x] Event Devices tab (administrators): presentation computers (assign / remove), paired
      controllers (unpair), viewers and their notification devices (remove)
- [x] Leave an event from the desktop app; administrators remove a computer from an event (Devices tab);
      the computer deletes that event's files and goes back to "Join an event"
- [x] Transition video between program items: each event's own (Files: Custom / Off);
      synced to presentation computers, played when the item changes on a screen

## Fixes after session 6

- **New documents did not reach presentation computers or tablets until much later** (reported by
  Resonance). Cause: receivers only synced at start-up and every 5 minutes, and the tablet's live control
  page loaded the program once. Fix: every change to an event's files or program (upload, new version,
  rename, delete, web link, item ↔ file assignment, program items, event details, computer assignment)
  now sends an immediate sync request to its assigned receivers over the relay; the tablet page reloads
  the program after each newer sync. Measured in the UI check: upload + assign → file on the
  presentation computer and under its item on the open tablet page in ~0.5 s. Confirmed the check fails
  with the fix disabled.
- Live web links: Next/Previous are now delivered inside the page (not as OS key presses), so they work
  while the operator console has keyboard focus.
- The desktop app accepts `RESONANCE_USER_DATA` (separate profile), so its tests — or a second receiver —
  can run beside a receiver already running on the same computer.

- Desktop app refresh: automatic sync on platform changes (seconds), on reconnect after an outage, and
  periodically (`RESONANCE_SYNC_MINUTES`, default 5); manual **Sync now** in the operator console and on
  the tablet with "Last synced" and sync problems; app menu with Sync now, Reload display window,
  Reload operator console, Toggle fullscreen, Move display (keyboard shortcuts). Reloading the display
  now also removes any live-website view left over it (bug found by the new test).

## Verification (session 6)

- `pnpm test`: **147 tests** (shared 17, platform 72, receiver 58) — incl. 11 sync tests (order,
  times, idempotency, superseded, rejected, remarks merge, items started later not ended, deleted
  items, archived events, future clocks, signed-out tablets keep their queue)
- New **offline recovery check** (`apps/platform/scripts/offline-check.ts`) in Chrome against a
  production build: open workspace → network off → reload (opens from the device) → start item,
  write remark, tick checklist offline → reload (3 changes still waiting) → colleague edits the same
  remark online → network back → synced; server shows the start time = offline tap time, both
  remarks kept, tick applied, event Live from the tap time — passes; screenshots reviewed
- Found and fixed while testing: the connection badge was never inserted into the header
- UI check and smoke test re-run on the new offline-first paths: pass

## Verification (session 5)

- `pnpm test`: **132 tests** (shared 13, platform 61, receiver 58), three consecutive clean runs
- New **UI end-to-end check** (`apps/platform/scripts/ui-check.ts`) drives the real coordinator UI
  in Chrome against a production build, a real receiver service and a headless display: login →
  event → items → upload .pptx/PDF → assign files → assign computer → readiness "Ready to start" →
  Live: Start (deck appears on the display via the relay) → Next (slide 2, dashboard shows 2/3) →
  holding screen on/off → Complete & start next (PDF shown) → checklist — passes; screenshots reviewed
- It found and I fixed two real UI bugs: the assign list didn't show computers registered after
  the page loaded; checklist ticks felt unresponsive until the server answered (now optimistic)
- Also fixed a test-harness race (parallel web builds) that made receiver tests flaky
- `scripts/smoke.sh`: passes

## Verification (session 4)

- `pnpm test`: **116 tests** — shared 13, platform 51, receiver 52 (sync 13, service 16,
  packages 5, real-Chrome viewer + tablet 14, Electron desktop shell 4)
- Screenshots inspected: PowerPoint slide (background, accent shape, title) renders faithfully;
  ZIP package renders with its CSS and fetched JSON. A blank frame in one capture was traced to
  capturing an out-of-process frame mid-repaint (verified correct after settling) — not a defect.
- Electron test launches the real app: a site sending `X-Frame-Options: DENY` opens in the native
  view and is driven remotely (keys, zoom, reload), hides for the holding screen, closes cleanly
- `scripts/smoke.sh` (production build): all previous steps plus a web link synced by the receiver
- **Not yet done:** real Resonance PowerPoint decks (fonts, SmartArt, charts) — please share a few
  representative decks for fidelity checks; Windows run; physical projector and tablet.

## Verification (session 3)

- `pnpm test`: **101 tests** — shared 12, platform 49, receiver 40 (sync 13, service
  protocol 16, real-Chrome viewer + tablet UI 11)
- Viewer screenshots inspected: PDF fit-to-screen, holding screen, video, tablet UI.
  This caught a real bug (the slideshow reported the first image's name after Next) — fixed.
- `scripts/smoke.sh` against a production build: Phases 1–2 plus unassigned-device refusal,
  assignment, `receiver serve` auto-sync + heartbeat visible in the workspace, PIN pairing — passes
- Electron app launched (hidden windows): display window connects, built-in screen detected,
  operator console paired
- **Not yet done:** a run on a real Windows machine, with a real external projector, and on a
  physical tablet. The Electron code is cross-platform, but has only been run on macOS.

## Verification (session 2)

- `pnpm test`: **71 tests** — shared 12, platform 46 (API tests on fresh PostgreSQL),
  receiver 13 (against a fake platform: resume after dropped connection, corruption,
  version replacement, offline verify, bad token, operator files preserved)
- `pnpm typecheck`, `pnpm build`: clean
- `scripts/smoke.sh` against a production build: Phase 1 flow + 60 MB upload, type
  rejection, assignment, device registration, **real receiver CLI sync**, platform sync
  status, no-op re-sync, tamper detection, repair → READY — passes
- 1 GB upload: ~2 s on localhost, server RSS peak ~216 MB
- **Still not done:** hands-on click-through of the UI on a real tablet/browser.

## Next up

- Phase 7 — field testing: real event rehearsal on the dedicated router, Windows presentation
  computer, projector, physical tablets; real Resonance decks; failure drills (pull the internet,
  pull the router, restart the receiver, unplug the projector)
- Installers: electron-builder for Windows (.exe) and macOS (.dmg) once certificates are ready;
  auto-start on login
- PowerPoint fidelity review with real decks; embedded-font handling
- Phase 5 — remote controls in the workspace, checklists, readiness check
  (built on `verify` + device sync status)
- Phase 6 — offline PWA, IndexedDB queue, sync + conflict resolution
- Cloud object-storage backup of uploaded files (`FileStorage` backend)

- **Stage timer** (new): countdown for speakers and sessions, shown on or hidden from the projector
  (corner or full screen, optional title, last-minute amber, overtime counting in red). It is controlled
  from the tablet / operator console and the platform's Live tab, and runs on the receiver (ADR-23). Tests:
  shared reducer tests, a receiver hub test, real-browser display and tablet tests, and a platform UI check step.
- **Interface redesign** (new): one shared design system for the admin portal and live control in the
  Resonance brand (ADR-24). Admin portal: left sidebar, event header with Now / Next / Schedule / Progress,
  a Live page split into the run of show and the screen, file rows with an actions menu, and in-app
  confirm dialogs instead of the browser's. Live control: landscape layout with the program on the left and
  the screen, holding screen and timer on the right; sync, readiness and pairing in a System view; bottom
  tabs on phones; sliders no longer snap back while being dragged during playback. Projector screens use the
  brand's deep green and fonts.
- **Remove completed events from a presentation computer** (new): in the desktop app's System view, once
  the platform marks the event Completed (confirmed online at that moment; ADR-25). Not downloaded again
  unless reopened. Tests: receiver purge rules, platform status endpoint, and an end-to-end run.
- **Embedded database lock** (new): a second process can no longer open (and corrupt) the development
  database; it gets a clear message instead (ADR-26).
- **Live control appearance**: Light (default, like every portal) / Dark / Auto per device.
- **Joining an event from the desktop app** (new): the app finds events open for joining on the local network (mDNS) or the built-in platform; the computer joins with the event PIN from the administrator; no terminal or token (ADR-30).
- **Unpairing tablets** (new): only an administrator, from Admin → Presentation computers (relayed to the computer; tablets have no Unpair button).
- **Timer in any corner** (new): the corner timer can sit in any of the four corners; sizes follow the
  screen's shorter side.
- **QR pairing** (new): the operator console shows a QR code that opens live control with the PIN filled
  in; **New PIN** invalidates old photos of it.
- **Event report** (new): Report tab with planned vs actual per day and for the whole event, notes and
  photos, a prompt when a day or the event completes, and a printable PDF (ADR-27).
- **Several screens** (new): one window per external screen, each with its own content, holding screen
  and timer visibility; a screen switcher in live control and the Live tab; per-screen names and fit
  modes (Fit / Fill / Stretch) with Identify, for LED walls and odd shapes (ADR-28).

## Known issues / limitations

- Multi-device updates arrive by polling (workspace 10 s; device status 3 s on the Live tab), not push.
- The relay is in-memory: a platform restart drops in-flight commands (receivers reconnect within seconds).
- Starting items does not change the event status unless the event is Ready (it then goes Live).
  Decided 2026-11-14: keep it that way; the Live dashboard warns while an event is Draft / In preparation.
- Login rate limiter is in-memory (single server instance assumed).
- Web content as a live URL (not an uploaded HTML/ZIP) is not supported yet.
- Uploaded files are stored only on the platform server's disk; no off-site backup yet.
- Receiver runs from the repository (`pnpm app` / `pnpm cli serve`); no packaged installer yet.
- Live control is plain HTTP on the LAN (PIN-paired tokens, no TLS) — run it on the dedicated
  Resonance router.
- PowerPoint: no animations/transitions (by decision); fidelity depends on the deck's features;
  slide notes are not shown.
- Live links need venue internet; in plain-browser mode, sites that forbid embedding do not show.
- In plain-browser mode, autoplay with sound needs one click on the display (Electron mode does not).
- Offline, only status / remarks / checklist / event status can be changed; schedule structure,
  uploads and assignments need the platform. Events must have been opened on the tablet while
  online to be available offline.
- iOS: "Add to Home Screen" uses the SVG icon; a PNG apple-touch-icon may be needed for a nicer
  home-screen icon. Service workers need HTTPS (or localhost) — the cloud deployment must use HTTPS.
- Deleting a file does not remove copies already synced to receivers until their next sync.
- The stage timer is not drawn over live websites (native browser view) and resets when the
  receiver restarts. On the platform's Live tab its state follows the heartbeat (a few seconds), and
  local changes are shown immediately.
- Times display in the device time zone; no per-event venue time zone.
