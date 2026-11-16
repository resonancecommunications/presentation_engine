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

## 2. Start the app

```bash
cd apps/receiver
pnpm app
```

From the repository root, `pnpm receiver:app` does the same.

## 3. Join an event (no terminal, no token)

1. **Administrator, on the platform:** open the event → **Presentation** tab →
   **Join from the desktop app** → **Open joining**. A 6-digit **event PIN**
   appears. Only administrators see it; give it to the technician.
2. **On the presentation computer:** the operator console shows **Join an
   event**. Events open for joining are found automatically:
   - **On this network:** a platform server on the same network announces
     itself (Bonjour / mDNS). Nothing to type.
   - **Online:** the Resonance platform address built into the app.
   - **Not listed?** Click **Enter the platform address**, for networks that
     block discovery.
3. Choose the event, enter the PIN, check the computer's name and click
   **Join**. The computer is registered and assigned to the event, and its
   files start downloading.
4. **Tablets:** scan the QR code under **System → Pair a tablet** (see
   section 5).

The app remembers the event. Next time it starts, it reconnects by itself.
To present another event, go to **System → This computer → Join another
event**. A computer is in one event at a time: joining a new one leaves the
previous one, and the previous event's files are deleted from the computer.

**Leaving an event:** **System → This computer → Leave event**. The platform
takes the computer off the event (this needs a connection). Its files are
closed on screen and deleted, and the app shows **Join an event** again. The
computer stays registered, so joining again keeps its name and history.

**Removed by the platform:** administrators take a computer off an event with
**Remove from event** in the event's **Devices** tab (it asks for
confirmation). The same tab assigns computers, lists the tablets paired for
live control (with **Unpair**), and lists the viewers with the devices they
get notifications on.
The computer finds out within seconds when it is online (or at its next sync).
It then does the same as leaving: it closes and deletes the event's files and
shows **Join an event**. Archived events keep their files until you remove
them.

**Joining closes on its own** after the event ends (plus 12 hours), when the
event is completed, and after 20 wrong PINs. In that last case the
administrator makes a **New PIN**. **New PIN** also stops an old PIN working,
and computers that already joined stay in the event. The administrator can
**Close joining** at any time.

The platform announces itself on the local network unless it is started with
`RESONANCE_ADVERTISE=0`. Its name in the list comes from
`RESONANCE_PLATFORM_NAME`. The built-in online address is set when the app is
built, with `RESONANCE_DEFAULT_PLATFORM_URL`.

### Advanced: connect with a token

For setups without the operator console (for example `pnpm cli serve`), an
administrator can register the computer under **Devices → Register manually**
and copy its token. Then run:

```bash
cd apps/receiver
pnpm cli configure --url https://your-platform-address --token rdev_PASTE_TOKEN
```

Both ways save the settings in `~/.resonance/receiver.json`
(Windows: `%USERPROFILE%\.resonance\receiver.json`). The file holds a
credential and only your user can read it. Add `--data-dir <folder>` to store
event files somewhere other than `~/Resonance`.

## 4. The app's windows

`pnpm app` builds the app and starts it, and it works from a VS Code terminal.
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

The app keeps the display awake and plays video without a click.

## Keeping files up to date

**Automatically.** The app updates the files of its assigned events:

- within seconds of a change on the platform: a file uploaded, replaced,
  renamed or deleted, files assigned to a program item, program items edited,
  or the computer assigned to an event
- as soon as the platform connection comes back after an outage
- every 5 minutes as a safety net (set `RESONANCE_SYNC_MINUTES` to change it)
- at start-up

The operator console and tablets update their program list by themselves after
each sync. There's no need to reload them.

**Manually.** Use any of these:

- **⟳ Sync now** in the operator console or on the tablet's live control page,
  next to "Last synced HH:MM" and any sync problem
- the app menu: **Receiver → Sync now**
- the platform: event → Presentation tab → **Sync & verify files on
  presentation computers** (also re-checks every file)
- the command line: `pnpm cli sync <eventId>`

## App menu and shortcuts

On macOS the menu is in the menu bar. On Windows it's in the operator console
window (the display window hides its menu).

| Menu item | Shortcut | Use it when |
| --- | --- | --- |
| Receiver → Sync now | ⌘⇧S / Ctrl+Shift+S | You want new files right away |
| Receiver → Reload display window | ⌘⇧R / Ctrl+Shift+R | The projector looks stuck. The display returns to the event screen; reopen the file from the controls |
| Receiver → Reload operator console | ⌘R / Ctrl+R | The operator console looks stuck |
| Receiver → Toggle display fullscreen | ⌘⇧F / Ctrl+Shift+F | Switch the display window between fullscreen and windowed |
| Receiver → Move display to the external screen | — | The display window ended up on the laptop screen |
| Receiver → Quit | ⌘Q / Alt+F4 | Stop the app |

## 5. Control it from a tablet

1. Connect the tablet to the same network as the presentation computer (the
   dedicated Resonance router at events).
2. **Quickest:** in the operator console, click the **PIN** chip (or open
   **System → Pair a tablet**) and scan the QR code with the tablet's camera.
   The PIN is filled in; name the device and tap **Pair**.
3. **Or** open the address shown there, for example
   `http://192.168.1.20:7420/control`, and enter the PIN. The tablet stays
   paired after that.

**From the platform** (event → **Presentation** tab, while the presentation
computer is online):

- **Open live control** opens the controls in this browser, already paired:
  the platform checks that you can work on the event, and the computer pairs
  the browser. Opening it again from the same browser replaces its earlier
  pairing. The browser must be on the venue network.
- **Share to device** shows a QR code to scan with a tablet or phone on the
  venue network. It opens live control with the PIN filled in; name the
  device and tap **Pair**.

Browsers paired this way are listed with the tablets (for example
"Dana · browser") and are unpaired the same way.

**New PIN** (next to the QR code) makes a fresh PIN: an old photo of the QR
code or PIN stops working, and tablets already paired stay paired. If the
computer has several network addresses, choose the one on the event Wi-Fi
above the QR code.

The platform's **Live** tab can also control the screen while there is
internet. Without internet, use the live control page.

**Unpairing a tablet:** only an administrator can, on the platform under
**Admin → Presentation computers**. Each computer lists its paired tablets
with an **Unpair** button; the presentation computer must be online. The
tablet loses control right away and shows the pairing screen. A tablet cannot
unpair itself. Without internet, `pnpm cli pin --reset` on the presentation
computer unpairs every tablet.

**Appearance:** live control is light by default, like the platform. Each
tablet (and the operator console) can switch to **Dark** (for dark venues) or
**Auto** (follows the device) under **System → This device**. The screen
preview stays dark, like the projector.

## Transition between items

When the program moves to another item (Start on the platform's Live tab, or a
file of another item on a tablet), the screen first plays the event's
transition video, while the next file opens underneath. It then shows the file
and starts it if it is a video or audio.

- **Which video:** administrators upload a default under **Admin → Branding**.
  An event can use its own video or turn transitions off (event →
  **Presentation** tab).
- **Downloads:** the computer downloads the video with the event's files. If it
  isn't there yet, nothing plays and the file simply opens.
- **When it doesn't play:** another file of the same item, a file opened from
  the file list, or slide changes don't trigger it.
- **Cutting it short:** any command (for example the holding screen, Close or
  another file) stops it.
- **Status:** live control shows "Transition playing…" while it runs.

## Stage timer

A countdown timer for speakers and sessions, in the **Stage timer** card of
the live control page (tablet and operator console) and in the platform's
**Live** tab.

- **Length:** 5–45 minute buttons, or type minutes and press **Set**.
- **Start / Pause**, **Reset**, **− 1 min / + 1 min** (also while running).
- **Title** (optional): text above the digits, for example the speaker's name.
- **Show on projector / Hide from projector:** the timer is hidden until you
  show it. It keeps running while hidden, so you can start it early and show
  it when the speaker begins.
- **Shown as:** **Corner** (small, over the slides) or **Full screen**
  (covers everything, for a "starts in" countdown). For Corner, the 2×2
  picker places it in any corner (top right by default), for example away
  from a slide's logo. Sizes follow the screen's shorter side, so it stays
  in proportion on wide LED walls and portrait screens.
- In the last minute the digits turn amber. After zero the timer keeps
  counting as overtime (`-0:12`) in red.

The timer runs on the presentation computer, so every tablet and the
projector show the same time, and it survives a display reload. It does not
appear over live websites (they are shown in a separate browser view). It
resets when the desktop app restarts.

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
| `RESONANCE_SYNC_MINUTES` | `5` | Safety-net sync interval, 1–120 minutes (changes on the platform arrive within seconds anyway) |
| `RESONANCE_USER_DATA` | app default | Separate app profile, for running a second copy beside the main one (testing) |

Example: `RESONANCE_PORT=7500 pnpm app`.

## Several screens (projector, LED wall, confidence monitor)

Connect each screen as an **extended** display (not mirrored). The app opens
one presentation window per external screen, numbered left to right, and
**each shows its own content**.

- **Choosing a screen:** live control, the operator console and the
  platform's Live tab show a switcher above the stage controls ("1 · Screen 1",
  "2 · Screen 2"). Files, Previous / Next, the holding screen and Show / Hide
  for the timer apply to the chosen screen. A file shown on another screen
  carries that screen's number in the program.
- **Each screen has its own holding screen.** A red banner appears for every
  screen that is held, each with its own **Return to event**.
- **Names and fit (desktop app, System → Screens):**
  - give each screen a name, for example "LED wall" or "Confidence monitor";
  - choose how content meets a screen of a different shape:
    - **Fit** (default): the whole slide is visible, with bars;
    - **Fill**: fills the screen and crops the edges, for wide LED walls;
    - **Stretch**: fills the screen and distorts the content.
  - **Identify** shows each screen's number and name on it for 3 seconds.
- Names and fit are kept on this computer for each screen. Unplugging a screen
  closes its window; the others keep running. With only the laptop screen,
  there is one window, as before.

## Removing a finished event from the computer

Event files stay on the computer after the event, so a show can always run
offline. To free the space, open **System** in the operator console (the
desktop app's own control window) and use **Stored on this computer**:

- **Remove files** is available only once the event is marked **Completed**
  (or archived) on the platform. Before that the button is disabled.
- The app checks the status with the platform at the moment you press it, so
  it needs a connection.
- It is refused while a file from that event is on screen; close it first.
- Only this computer's copy is deleted. The platform keeps every file and is
  told the files are gone (the Files tab shows them as missing on this
  computer).
- The event is not downloaded again while it stays completed. If someone
  reopens it on the platform (**Resume live**), it downloads again at the next
  sync.

Tablets cannot remove files; only the desktop app on the presentation
computer can.

### When an administrator revokes the computer

Revoking it under **Admin → Presentation computers** removes it from the
platform. As soon as the app next reaches the platform (within seconds when
online), it:

- closes whatever is on screen;
- deletes every event's files from the computer;
- unpairs its tablets (the pairing PIN changes);
- forgets the platform, and shows **Join an event** with a notice.

Events it was in get a new join PIN. To use the computer again, pick the event
from the list and enter the new PIN from the administrator, then pair the
tablets again. A computer that is offline when it is revoked keeps working from
its files until it next connects.

## Where things are stored

```
~/Resonance/
  Events/<event id>/
    presentations/  videos/  images/  audio/  documents/  web_content/
    manifest.json             event details and the check status of each file
  purged.json                 events removed after completion (not downloaded again)
  .receiver/
    pairing.json              PIN and paired tablets
    operator-token            the operator console's own access
```

Files you add to these folders by hand are never deleted by a sync.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| "Electron failed to install correctly" | `node node_modules/electron/install.js` in `apps/receiver` |
| The app opens without platform data ("running offline") | Check the network. If the event is no longer listed under **System → This computer**, use **Join another event** with a fresh PIN from the administrator |
| **Join an event** lists nothing | The administrator must open joining in the event's Presentation tab. The platform server must be on the same network (or online), and the network must allow Bonjour/mDNS. Otherwise use **Enter the platform address** |
| "Wrong PIN" or "Joining is closed" | Ask the administrator for the current PIN. After 20 wrong PINs, joining closes until they make a new PIN |
| The tablet cannot open the live control page | Same Wi-Fi as the computer? Client/AP isolation off on the router? Firewall prompt allowed? |
| Display window on the laptop instead of the projector | Set the display to extend, not mirror; unplug and replug the cable |
| An event or file is missing on the computer | Check the event's Presentation tab: is the computer assigned? Then press **Sync now** (System view). If it still fails, read "Last sync problem" in the operator console |
| The timer is running but not on the projector | Press **Show on projector** in the Stage timer card. Live websites cover it: close the website or use the full-screen timer once it is closed |
| The projector looks stuck | Menu → Receiver → Reload display window (⌘⇧R / Ctrl+Shift+R), then reopen the file |
| "Port already in use" | Another copy is running. Close it, or start with a different `RESONANCE_PORT` |
| Video plays without sound | Check the computer's audio output and volume |
| **Remove files** is disabled | The event is not marked Completed on the platform yet, or the platform is unreachable |
| Old events still show after the platform's database was reset | They are this computer's local copies. Join the event again from the app with a new PIN, then remove the old events (or delete their folders under `~/Resonance/Events/` with the app closed) |

**To quit:** close the display window, or press ⌘Q (macOS) / Alt+F4 (Windows).
