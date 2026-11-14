# Project status

_Last updated: 2026-11-14 (session 3)_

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

- Phase 4 — in-browser PowerPoint renderer (decided: web renderer, no animations/transitions
  for now), ZIP web packages and live URLs, renderer polish
- Installers: electron-builder for Windows (.exe) and macOS (.dmg), code signing, auto-start
- Phase 5 — remote controls in the workspace, checklists, readiness check
  (built on `verify` + device sync status)
- Phase 6 — offline PWA, IndexedDB queue, sync + conflict resolution
- Cloud object-storage backup of uploaded files (`FileStorage` backend)

## Known issues / limitations

- Multi-device updates arrive by polling (10 s), not push.
- Login rate limiter is in-memory (single server instance assumed).
- Web content as a live URL (not an uploaded HTML/ZIP) is not supported yet.
- Uploaded files are stored only on the platform server's disk; no off-site backup yet.
- Receiver runs from the repository (`pnpm app` / `pnpm cli serve`); no packaged installer yet.
- Live control is plain HTTP on the LAN (PIN-paired tokens, no TLS) — acceptable on a
  closed venue network; use a dedicated/secured Wi-Fi.
- In plain-browser mode, autoplay with sound needs one click on the display (Electron mode does not).
- Coordinator item status updates (start/complete) still go through the platform; offline
  status recording arrives with Phase 6.
- Deleting a file does not remove copies already synced to receivers until their next sync.
- Times display in the device time zone; no per-event venue time zone.
