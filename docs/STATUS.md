# Project status

_Last updated: 2026-11-14 (session 2)_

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

- Phase 3 — receiver runtime: long-running service, LAN WebSocket command channel
  (tablet ↔ receiver, acks, auth), fullscreen viewer window on the external display,
  periodic auto-sync, connection status in the workspace
- Phase 4 — renderers: PDF.js, video/audio, images/slideshow, web content;
  PowerPoint rendering approach (needs a decision before Phase 4)
- Phase 5 — remote controls in the workspace, checklists, readiness check
  (built on `verify` + device sync status)
- Phase 6 — offline PWA, IndexedDB queue, sync + conflict resolution
- Cloud object-storage backup of uploaded files (`FileStorage` backend)

## Known issues / limitations

- Multi-device updates arrive by polling (10 s), not push.
- Login rate limiter is in-memory (single server instance assumed).
- Any registered device can fetch any event's manifest/files (no per-event device assignment yet).
- Web content as a live URL (not an uploaded HTML/ZIP) is not supported yet.
- Uploaded files are stored only on the platform server's disk; no off-site backup yet.
- Receiver runs via `tsx` from the repository; no packaged installer yet.
- Deleting a file does not remove copies already synced to receivers until their next sync.
- Times display in the device time zone; no per-event venue time zone.
