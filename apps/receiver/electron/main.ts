/**
 * Resonance Presentation Receiver — desktop shell (Windows & macOS).
 *
 * Runs the receiver service in-process and manages two windows:
 *  - Presentation window: frameless fullscreen on the external display
 *    (projector / LED). Falls back to a window on the main screen when only
 *    one display is connected (F toggles fullscreen there).
 *  - Operator console: the control app on the laptop screen, pre-paired,
 *    showing the tablet pairing PIN and LAN address.
 *
 * Follows display hot-plugging, blocks display sleep, autoplays media
 * without a user gesture, and refuses navigation away from the receiver.
 * Live website links are shown in a native browser view (see webView.ts).
 */
import { app, BrowserWindow, Menu, powerSaveBlocker, screen, shell, type Display, type MenuItemConstructorOptions } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig, loadDataDir } from "../src/config.ts";
import { PlatformClient } from "../src/platformClient.ts";
import { startReceiver, type ReceiverHandle } from "../src/service/index.ts";
import { installWebView } from "./webView.ts";

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.setName("Resonance Receiver");
// Separate profile (and single-instance lock) — lets tests or a second receiver run beside the real one.
if (process.env.RESONANCE_USER_DATA) app.setPath("userData", process.env.RESONANCE_USER_DATA);

const HIDE = process.env.RESONANCE_HIDE_WINDOWS === "1"; // automated launch checks
const FORCE_FULLSCREEN = process.argv.includes("--fullscreen");
const PORT = Number(process.env.RESONANCE_PORT ?? 7420);

let receiver: ReceiverHandle | null = null;
let presentation: BrowserWindow | null = null;
let operator: BrowserWindow | null = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => operator?.show());
  app.whenReady().then(main, (err) => {
    console.error(err);
    app.exit(1);
  });
}

async function main() {
  let dataDir: string;
  let platform: { url: string; token: string; deviceName: string | null } | undefined;
  try {
    const config = await loadConfig();
    dataDir = config.dataDir;
    const me = await new PlatformClient(config.platformUrl, config.deviceToken).whoAmI().catch(() => null);
    platform = { url: config.platformUrl, token: config.deviceToken, deviceName: me?.device.name ?? null };
  } catch {
    dataDir = await loadDataDir(); // not configured: offline, local files only
  }

  const webDir = path.join(app.getAppPath(), "dist", "web");
  receiver = await startReceiver({ dataDir, platform, port: PORT, webDir, buildWeb: false });
  console.log(`[receiver] running on ${receiver.localUrl}; PIN ${receiver.pairing.pin}`);

  powerSaveBlocker.start("prevent-display-sleep");
  const webView = installWebView(() => presentation);
  presentation = createPresentationWindow(receiver.localUrl);
  // A reloaded display page starts clean: remove any website view left over it.
  presentation.webContents.on("did-start-loading", () => webView.close());
  operator = createOperatorWindow(receiver.localUrl, await operatorToken(receiver, dataDir));
  placePresentation();
  installMenu();
  for (const ev of ["display-added", "display-removed", "display-metrics-changed"] as const) {
    screen.on(ev as "display-added", () => placePresentation());
  }
}

/**
 * Application menu: manual refresh and recovery without restarting the app.
 * (macOS: the menu bar; Windows: the operator console's menu bar — the
 * display window hides its menu.)
 */
function installMenu() {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    {
      label: "Receiver",
      submenu: [
        { label: "Sync now", accelerator: "CmdOrCtrl+Shift+S", click: () => void receiver?.scheduler.syncAll() },
        { type: "separator" },
        {
          label: "Reload display window",
          accelerator: "CmdOrCtrl+Shift+R",
          // The display returns to the event screen; reopen the file from the controls.
          click: () => presentation?.webContents.reload(),
        },
        { label: "Reload operator console", accelerator: "CmdOrCtrl+R", click: () => operator?.webContents.reload() },
        {
          label: "Toggle display fullscreen",
          accelerator: "CmdOrCtrl+Shift+F",
          click: () => presentation?.setFullScreen(!presentation.isFullScreen()),
        },
        { label: "Move display to the external screen", click: () => placePresentation() },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** One persistent token for this computer's operator console (not re-issued every launch). */
async function operatorToken(r: ReceiverHandle, dataDir: string): Promise<string> {
  const file = path.join(dataDir, ".receiver", "operator-token");
  const existing = await readFile(file, "utf8").catch(() => "");
  if (existing && r.pairing.verify(existing.trim())) return existing.trim();
  const token = await r.pairing.issue("Operator console");
  await writeFile(file, token, { mode: 0o600 });
  return token;
}

function lockDown(win: BrowserWindow, origin: string) {
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(origin)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url) && !url.startsWith(origin)) void shell.openExternal(url);
    return { action: "deny" };
  });
}

function createPresentationWindow(origin: string): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    title: "Resonance Display",
    backgroundColor: "#000000",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  lockDown(win, origin);
  void win.loadURL(`${origin}/display`);
  win.once("ready-to-show", () => !HIDE && win.showInactive());
  win.on("closed", () => {
    presentation = null;
    app.quit();
  });
  return win;
}

function createOperatorWindow(origin: string, token: string): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 820,
    title: "Resonance Receiver — Operator",
    backgroundColor: "#060908",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  lockDown(win, origin);
  // The fragment never leaves this computer; the control app stores it locally.
  void win.loadURL(`${origin}/control#token=${encodeURIComponent(token)}`);
  win.once("ready-to-show", () => !HIDE && win.show());
  win.on("closed", () => (operator = null));
  return win;
}

/** Puts the presentation window on the external display (or a window on the only screen). */
function placePresentation() {
  if (!presentation || !receiver) return;
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const external = displays.find((d) => d.id !== primary.id);
  const target: Display = external ?? primary;

  if (external || FORCE_FULLSCREEN) {
    presentation.setFullScreen(false);
    presentation.setBounds(target.bounds);
    presentation.setFullScreen(true);
    presentation.setAlwaysOnTop(!!external, "screen-saver");
  } else {
    // Single screen: keep the operator console usable; press F in the display to go fullscreen.
    presentation.setAlwaysOnTop(false);
    presentation.setFullScreen(false);
    const { x, y, width, height } = primary.workArea;
    presentation.setBounds({ x: x + Math.round(width * 0.45), y: y + 40, width: Math.round(width * 0.5), height: Math.round(width * 0.5 * 9 / 16) });
  }
  operator?.setBounds({ ...operator.getBounds(), x: primary.workArea.x + 40, y: primary.workArea.y + 40 });

  receiver.setScreens(
    displays.map((d) => ({
      id: String(d.id),
      label: d.label || `${d.size.width}×${d.size.height}`,
      width: d.size.width,
      height: d.size.height,
      primary: d.id === primary.id,
      presentation: d.id === target.id,
    })),
  );
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  void receiver?.close();
});
