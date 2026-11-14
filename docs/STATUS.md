# Project status

_Last updated: 2026-11-14 (session 1)_

## Completed — Phase 1: Foundation

- [x] Monorepo (pnpm): `apps/platform`, `packages/shared`
- [x] PostgreSQL schema + first migration (`drizzle/0000_initial_schema.sql`);
      embedded PGlite for dev/tests, `DATABASE_URL` for production
- [x] Authentication: login/logout, scrypt passwords, hashed DB sessions,
      rate limiting, Origin check, password change, admin/coordinator roles
- [x] User management (admin): create, deactivate/reactivate
- [x] Events: create, list (filter by status, archived hidden by default),
      edit with optimistic concurrency, lifecycle transitions, delete drafts,
      coordinator assignment, event remarks, archived = read-only
- [x] Schedule: add (chronological insert), edit, delete, reorder, remarks,
      manual correction of actual times
- [x] Live execution: Start / Complete / Skip / Delay / Reset / Reopen,
      auto-complete previous item, auto-live on first start, actual timestamps
- [x] Timing engine: start/end/duration variance, delay propagation,
      projected end, current delay, overrun / late detection
- [x] Activity history per event
- [x] Tablet-first UI: login, event list, new event, event workspace
      (live summary, program, details, activity), users, account

## Verification

- `pnpm test`: 39 tests (9 shared timing/rules, 30 API integration tests on a
  fresh PostgreSQL per test file: auth, users, events, schedule, live execution)
- `pnpm typecheck`, `pnpm build`: clean
- `scripts/smoke.sh` against a production build with the persistent database: passes
- **Not yet done:** hands-on check of the UI on a real tablet/browser. Pages
  were verified to build and serve; interactive behaviour was not clicked through.

## Next up

- Phase 2 — files: uploads + validation, per-event storage, program item ↔
  file links, versions + SHA-256 checksums, event manifest generation
- Phase 3 — receiver: device registration, manifest download + verification,
  LAN WebSocket command channel with acks, fullscreen viewer on the external display
- Phase 4 — renderers (PDF.js, video/audio, images, web; PPTX approach to decide)
- Phase 5 — remote controls in the workspace, checklists, readiness check
- Phase 6 — offline PWA, IndexedDB queue, sync + conflict resolution
- Phase 7 — field testing

## Known issues / limitations

- Multi-device updates arrive by polling (10 s), not push.
- Login rate limiter is in-memory (fine for a single server instance).
- No password reset by email; admins create users with an initial password.
- Times display in the device time zone; no per-event venue time zone yet.
- Event start/end are not enforced against program item times (intentional for now).
- Coordinator app requires connectivity to the platform (offline is Phase 6).
