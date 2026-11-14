# Running the Resonance Receiver desktop app

The desktop app runs on the **presentation computer**, the one connected to the
projector or LED screen. It works on macOS and Windows. It:

- downloads and verifies the files of every event the computer is assigned to
- shows content fullscreen on the external display
- lets the coordinator's tablet control the screen over the venue network, with no internet needed

There is no installer yet, so the app runs from this repository.

> Windows has not been tested on real hardware yet. Note anything that behaves
> differently from macOS.

## 1. Install once

You need **Node.js 22 or newer** and **pnpm 9**.

```bash
# from the repository root
corepack enable          # provides pnpm, if it is not installed
pnpm install
```

If starting the app later fails with "Electron failed to install correctly",
download the Electron binary manually:

```bash
cd apps/receiver
node node_modules/electron/install.js
```

## 2. Register the computer on the platform

The platform must be running and reachable from this computer.

1. Sign in as an administrator → **Devices** → **Register a presentation computer**.
   Give it a name, for example "Main stage laptop".
2. **Copy the token now.** It is shown only once. If it is lost, revoke the
   device and register it again.
3. Open the event → **Presentation** tab → assign the computer to the event.

For a local test on one machine, start the platform in another terminal with
`pnpm dev` (address `http://localhost:3000`). To create the first
administrator, see the main [README](../README.md).

## 3. Connect the app to the platform

```bash
cd apps/receiver
pnpm cli configure --url https://your-platform-address --token rdev_PASTE_TOKEN
```

This checks the token with the platform and saves the settings in
`~/.resonance/receiver.json` (Windows: `%USERPROFILE%\.resonance\receiver.json`).
The file contains a credential and is readable only by your user.

Optional: `--data-dir <folder>` stores event files somewhere other than the
default `~/Resonance`.

## 4. Start the app

```bash
cd apps/receiver
pnpm app
```

From the repository root, `pnpm receiver:app` does the same. The command
builds the app and starts it, and it works from a VS Code terminal.

Two windows open:

| Window | Where | What it is |
| --- | --- | --- |
| **Display** | Fullscreen on the external display | What the audience sees: content, the event screen or the holding screen |
| **Operator console** | Laptop screen | The live controls, plus the **address** and **PIN** for pairing tablets |

- **External display connected:** the display window goes fullscreen there.
  Plugging the display in or out while the app runs moves the window.
- **Laptop screen only:** the display window opens as a normal window. Press
  **F** inside it for fullscreen, or start with `pnpm app --fullscreen`.
- Set the projector to **extend** the desktop, not mirror it
  (macOS: System Settings → Displays; Windows: Win+P → Extend).
- **First start:** when the firewall asks whether to accept incoming network
  connections, choose **Allow** (on Windows, for private networks). Without
  it, tablets cannot connect.

The app keeps the display awake, plays video without a click, and syncs its
assigned events at start-up and every 5 minutes.

## 5. Control it from a tablet

1. Connect the tablet to the same network as the presentation computer (the
   dedicated Resonance router at events).
2. Open the address shown in the operator console, for example
   `http://192.168.1.20:7420/control`, or use **Open live control** in the
   event's Presentation tab.
3. Enter the PIN from the operator console. The tablet stays paired after that.

The platform's **Live** tab can also control the screen while there is
internet. Without internet, use the live control page.

## Useful commands

All run in `apps/receiver`:

| Command | What it does |
| --- | --- |
| `pnpm app` | Start the desktop app |
| `pnpm cli status` | Check the platform connection and list the events stored on this computer |
| `pnpm cli sync <eventId>` | Sync one event now (the ID is the last part of the event page's address) |
| `pnpm cli verify <eventId>` | Check every local file against its checksum; works offline |
| `pnpm cli pin` | Show the tablet pairing PIN |
| `pnpm cli pin --reset` | New PIN, and unpair every tablet |
| `pnpm cli serve` | Run without the desktop app; then open `http://localhost:7420/display` fullscreen in Chrome or Edge |

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `RESONANCE_PORT` | `7420` | Port for the display page and tablet control |
| `RESONANCE_DATA_DIR` | `~/Resonance` | Where event files are stored |
| `RESONANCE_CONFIG` | `~/.resonance/receiver.json` | Settings file to use |

Example: `RESONANCE_PORT=7500 pnpm app`.

## Where things are stored

```
~/Resonance/
  Events/<event id>/
    presentations/  videos/  images/  audio/  documents/  web_content/
    manifest.json             event details and the check status of each file
  .receiver/
    pairing.json              PIN and paired tablets
    operator-token            the operator console's own access
```

Files you add to these folders by hand are never deleted by a sync.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| "Electron failed to install correctly" | `node node_modules/electron/install.js` in `apps/receiver` |
| The app opens without platform data ("running offline") | Run `pnpm cli status`. Check the platform address, the internet connection and the token; re-run `configure` if needed |
| The tablet cannot open the live control page | Same Wi-Fi as the computer? Client/AP isolation off on the router? Firewall prompt allowed? |
| Display window on the laptop instead of the projector | Set the display to extend, not mirror; unplug and replug the cable |
| An event or file is missing on the computer | Check the event's Presentation tab: is the computer assigned? Then `pnpm cli sync <eventId>` |
| "Port already in use" | Another copy is running. Close it, or start with a different `RESONANCE_PORT` |
| Video plays without sound | Check the computer's audio output and volume |

**To quit:** close the display window, or press ⌘Q (macOS) / Alt+F4 (Windows).
