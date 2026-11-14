# Resonance Presentation Receiver

Runs on the presentation computer (the one connected to the projector / LED
screen). Current scope: **pre-event file synchronisation and offline
verification**. The fullscreen viewer and LAN command channel come in Phase 3–4.

## Setup

1. An administrator registers the computer on the platform: **Devices → Register**.
   Copy the device token (shown once).
2. On the presentation computer (Node.js 22+, repository checked out, `pnpm install`):

```bash
cd apps/receiver
pnpm cli configure --url https://platform.example --token rdev_…   # optional: --data-dir <dir>
pnpm cli status
```

Config is stored in `~/.resonance/receiver.json` (mode 0600). Environment
overrides: `RESONANCE_PLATFORM_URL`, `RESONANCE_DEVICE_TOKEN`,
`RESONANCE_DATA_DIR`, `RESONANCE_CONFIG`.

## Commands

| Command | Network | What it does |
| --- | --- | --- |
| `sync <eventId>` | needed | Downloads the event manifest and every file, resumes interrupted downloads, verifies SHA-256, removes outdated versions, reports status to the platform |
| `verify <eventId> [--report]` | not needed | Re-hashes every local file; prints READY / NOT READY. `--report` sends the result when online |
| `events` | not needed | Lists events stored locally |
| `status` | optional | Platform connectivity + local events |

Exit codes: `0` ok, `2` files missing/corrupted, `1` error.

## Local layout

```
~/Resonance/Events/<eventId>/
  presentations/  videos/  images/  audio/  documents/  web_content/
  manifest.json          # platform manifest + local per-file state
```

Files are named `<fileId>_v<version>_<name>.<ext>`. Paths are derived only
from validated fields, never from server-supplied paths. Files you place in
these folders yourself are never deleted by sync.
