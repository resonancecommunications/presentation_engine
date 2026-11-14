# Resonance Presentation Receiver

Runs on the presentation computer (Windows or macOS) connected to the
projector / LED screen. It:

- keeps every event it is **assigned to** synced from the platform (checksum-verified, resumable)
- shows content fullscreen on the **external display** (Electron shell) — PowerPoint (.pptx),
  PDF, images (with slideshow), video, audio, uploaded HTML, ZIP web packages and live web links
- serves the **live control** page to the coordinator's tablet over the venue network
  and executes its commands, with acknowledgements
- works with **no internet** during the event (local files + LAN only)

Step-by-step guide for running the desktop app: [docs/DESKTOP_APP.md](../../docs/DESKTOP_APP.md).

## Set up a presentation computer

1. Platform: **Devices → Register a presentation computer**, copy the token (shown once).
2. Platform: open the event → **Presentation** tab → assign the computer.
3. On the presentation computer (Node.js 22+, repository checked out, `pnpm install`):

```bash
cd apps/receiver
pnpm cli configure --url https://platform.example --token rdev_…   # optional: --data-dir <dir>
pnpm app            # desktop app: display on the external screen + operator console
# or, without Electron:
pnpm cli serve      # then open http://localhost:7420/display fullscreen in Chrome/Edge
```

If the Electron binary is missing after install: `node node_modules/electron/install.js`.

4. On the tablet (same network): open the **Live control** link from the event's
   Presentation tab (or `http://<computer-ip>:7420/control`) and enter the PIN shown
   in the operator console / `serve` output. Pairing is remembered.

## Desktop app behaviour

- Presentation window goes frameless fullscreen on the first non-primary display and
  follows displays being plugged / unplugged. With a single screen it opens as a window
  (press **F** in it to go fullscreen, or start with `pnpm app -- --fullscreen`).
- Operator console on the laptop screen: pre-paired control app + tablet PIN + LAN address.
- Display sleep is blocked; media autoplays without a click.
- Live web links open in a native browser view (works with sites that refuse to be embedded);
  Next/Previous send arrow keys and scroll; it hides under the holding screen.
- In plain-browser mode (`serve`), browsers may block autoplay with sound: the control app
  shows "Display needs a click" — click the display window once.

## Commands

| Command | Network | What it does |
| --- | --- | --- |
| `serve [--port 7420]` | optional | Receiver service: LAN control server, display page, auto-sync of assigned events every 5 min, heartbeat every 30 s |
| `sync <eventId>` | needed | One-off sync of an event |
| `verify <eventId> [--report]` | not needed | Re-hash every local file; READY / NOT READY |
| `events` / `status` | – / optional | Local events; platform connectivity |
| `pin [--reset]` | not needed | Show the pairing PIN; `--reset` also unpairs every tablet |

## LAN endpoints (port 7420)

| Path | Who |
| --- | --- |
| `/control` | tablet / operator (pair with PIN) |
| `/display` | this computer only |
| `/files/<event>/<file>` | this computer only (the viewer) |
| `/web/<event>/<file>/…` | extracted ZIP web packages, this computer only |
| `/api/pair`, `/api/state`, `/api/events/<id>`, `/api/operator` | paired controllers (`/api/operator` local only) |
| `/ws` | control channel: controllers (token) and the display (local only) |

## Local layout

```
~/Resonance/
  Events/<eventId>/{presentations,videos,images,audio,documents,web_content}/  manifest.json
  .receiver/pairing.json     PIN + paired tablet token hashes (0600)
```

## Tests

`pnpm test` — sync engine (fake platform), service protocol, package extraction, real-browser
viewer + tablet UI tests, and desktop-shell tests that launch Electron (`SKIP_ELECTRON_TESTS=1`
to skip on machines without a display) (uses installed Chrome/Edge; `CHROME_PATH` to override; skipped if none;
`VIEWER_SCREENSHOTS=<dir>` saves screenshots).
