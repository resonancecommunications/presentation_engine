/**
 * Resonance Presentation Receiver — desktop shell (Windows & macOS).
 *
 * Runs the receiver service in-process and manages two windows:
 *  - Presentation windows: one frameless fullscreen window per external
 *    display (projector, LED wall, confidence monitor), each showing its own
 *    content. Falls back to a window on the main screen when only one display
 *    is connected (F toggles fullscreen there).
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
import { defaultConfigPath, loadConfig, loadDataDir } from "../src/config.ts";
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
/** Presentation windows by display id; each loads /display?screen=<id>. */
const presentations = new Map<string, BrowserWindow>();
/** Windows closed by the app itself (screen unplugged): closing them must not quit. */
const closingByApp = new WeakSet<BrowserWindow>();
let webView: ReturnType<typeof installWebView> | null = null;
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
  let platform: { url: string; token: string; deviceName: string | null; joinedEvent?: { id: string; title: string } | null } | undefined;
  try {
    const config = await loadConfig();
    dataDir = config.dataDir;
    const me = await new PlatformClient(config.platformUrl, config.deviceToken).whoAmI().catch(() => null);
    platform = { url: config.platformUrl, token: config.deviceToken, deviceName: me?.device.name ?? null, joinedEvent: config.joinedEvent ?? null };
  } catch {
    dataDir = await loadDataDir(); // not joined yet: local files only until an event is joined
  }

  const webDir = path.join(app.getAppPath(), "dist", "web");
  // Not joined yet: the operator console shows "Join an event" (saved to the config file).
  receiver = await startReceiver({ dataDir, platform, port: PORT, webDir, buildWeb: false, configFile: defaultConfigPath() });
  console.log(`[receiver] running on ${receiver.localUrl}; PIN ${receiver.pairing.pin}`);

  powerSaveBlocker.start("prevent-display-sleep");
  webView = installWebView((win) => [...presentations.values()].includes(win));
  operator = createOperatorWindow(receiver.localUrl, await operatorToken(receiver, dataDir));
  placePresentation(true);
  installMenu();
  screen.on("display-added", () => schedulePlacement());
  screen.on("display-removed", () => schedulePlacement());
  // A window going fullscreen hides the menu bar and changes the display's work
  // area, which fires this event again: only real changes (resolution,
  // arrangement, scaling, rotation) move the windows, or they loop forever.
  screen.on("display-metrics-changed", (_e, _d, changed) => {
    if (changed.every((m) => m === "workArea")) return;
    schedulePlacement();
  });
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
          click: () => presentations.forEach((w) => w.webContents.reload()),
        },
        { label: "Reload operator console", accelerator: "CmdOrCtrl+R", click: () => operator?.webContents.reload() },
        {
          label: "Toggle display fullscreen",
          accelerator: "CmdOrCtrl+Shift+F",
          click: () => presentations.forEach((w) => w.setFullScreen(!w.isFullScreen())),
        },
        { label: "Put display windows on the screens", click: () => placePresentation(true) },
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
  const token = await r.pairing.issueOperator();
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

function createPresentationWindow(origin: string, screenId: string): BrowserWindow {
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
  void win.loadURL(`${origin}/display?screen=${encodeURIComponent(screenId)}`);
  // A reloaded display page starts clean: remove any website view left over it.
  win.webContents.on("did-start-loading", () => webView?.close(win));
  win.once("ready-to-show", () => !HIDE && win.showInactive());
  win.on("closed", () => {
    presentations.delete(screenId);
    webView?.forget(win);
    // Closing a display window by hand quits the app (as before); unplugging a screen does not.
    if (!closingByApp.has(win)) app.quit();
  });
  return win;
}

function createOperatorWindow(origin: string, token: string): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 820,
    title: "Resonance Receiver — Operator",
    backgroundColor: "#f5f7f6",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  lockDown(win, origin);
  // The fragment never leaves this computer; the control app stores it locally.
  void win.loadURL(`${origin}/control#token=${encodeURIComponent(token)}`);
  win.once("ready-to-show", () => !HIDE && win.show());
  win.on("closed", () => (operator = null));
  return win;
}

/** Screen events arrive in bursts while a display connects: place once it settles. */
let placementTimer: NodeJS.Timeout | null = null;
function schedulePlacement() {
  if (placementTimer) clearTimeout(placementTimer);
  placementTimer = setTimeout(() => {
    placementTimer = null;
    placePresentation();
  }, 500);
}

/** The display layout the windows were last placed for (ids and bounds, not work areas). */
let placedLayout = "";
/** Windows in a fullscreen animation (macOS): left alone until it finishes. */
const inTransition = new Set<BrowserWindow>();

const onDisplay = (win: BrowserWindow, d: Display) => screen.getDisplayMatching(win.getBounds()).id === d.id;

/** Fullscreen on display `d`, without toggling a window that is already there (or still animating). */
function fullscreenOn(win: BrowserWindow, d: Display) {
  if (inTransition.has(win)) return;
  if (win.isFullScreen() && onDisplay(win, d)) return;
  const settle = (ev: "enter-full-screen" | "leave-full-screen", then?: () => void) => {
    inTransition.add(win);
    const done = () => {
      clearTimeout(fallback);
      inTransition.delete(win);
      then?.();
    };
    const fallback = setTimeout(() => {
      win.removeListener(ev as "enter-full-screen", done);
      done();
    }, 3000);
    win.once(ev as "enter-full-screen", done);
  };
  const enter = () => {
    if (win.isDestroyed()) return;
    win.setBounds(d.bounds);
    settle("enter-full-screen");
    win.setFullScreen(true);
  };
  if (win.isFullScreen()) {
    // On the wrong display: leave fullscreen first, move once that has finished.
    settle("leave-full-screen", enter);
    win.setFullScreen(false);
  } else enter();
}

/**
 * One presentation window per external display, numbered left to right (or a
 * window on the main screen when it is the only one). Follows hot-plugging.
 * Does nothing when the layout has not changed, unless forced (menu, start-up).
 */
function placePresentation(force = false) {
  if (!receiver) return;
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const externals = displays.filter((d) => d.id !== primary.id).sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  const targets: Display[] = externals.length ? externals : [primary];
  const layout = JSON.stringify([primary.id, displays.map((d) => [d.id, d.bounds, d.scaleFactor, d.rotation])]);
  if (!force && layout === placedLayout && targets.every((t) => presentations.has(String(t.id)))) return;
  placedLayout = layout;

  for (const [id, win] of presentations) {
    if (targets.some((t) => String(t.id) === id)) continue;
    closingByApp.add(win);
    inTransition.delete(win);
    win.close();
  }
  for (const d of targets) {
    const id = String(d.id);
    let win = presentations.get(id);
    if (!win) {
      win = createPresentationWindow(receiver.localUrl, id);
      presentations.set(id, win);
    }
    if (externals.length || FORCE_FULLSCREEN) {
      fullscreenOn(win, d);
      win.setAlwaysOnTop(externals.length > 0, "screen-saver");
    } else {
      // Single screen: keep the operator console usable; press F in the display to go fullscreen.
      win.setAlwaysOnTop(false);
      if (win.isFullScreen() && !inTransition.has(win)) win.setFullScreen(false);
      const { x, y, width, height } = primary.workArea;
      win.setBounds({ x: x + Math.round(width * 0.45), y: y + 40, width: Math.round(width * 0.5), height: Math.round(width * 0.5 * 9 / 16) });
    }
  }
  operator?.setBounds({ ...operator.getBounds(), x: primary.workArea.x + 40, y: primary.workArea.y + 40 });

  const info = (d: Display, presentation: boolean) => ({
    id: String(d.id),
    label: d.label || `${d.size.width}×${d.size.height}`,
    width: d.size.width,
    height: d.size.height,
    primary: d.id === primary.id,
    presentation,
  });
  // Presentation screens first, in order: the receiver numbers them 1, 2, 3…
  receiver.setScreens([...targets.map((d) => info(d, true)), ...displays.filter((d) => !targets.includes(d)).map((d) => info(d, false))]);
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  void receiver?.close();
});
