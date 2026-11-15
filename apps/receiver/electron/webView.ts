import { BrowserWindow, ipcMain, session, WebContentsView } from "electron";

/**
 * Live website views for the presentation windows (one per screen). A
 * WebContentsView layered over a display page, in its own session (no access
 * to receiver storage), with all permission requests (camera, location,
 * notifications…) denied and pop-ups opened in place. Driven by each display
 * page through the preload bridge.
 */
export function installWebView(isPresentation: (win: BrowserWindow) => boolean): { close: (win: BrowserWindow) => void; forget: (win: BrowserWindow) => void } {
  const views = new Map<BrowserWindow, { view: WebContentsView; homeUrl: string; layout: () => void }>();
  const webSession = session.fromPartition("persist:resonance-web");
  webSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  const fromDisplay = (e: Electron.IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || !isPresentation(win)) throw new Error("Not allowed");
    return win;
  };

  const close = (win: BrowserWindow) => {
    const v = views.get(win);
    if (!v) return;
    views.delete(win);
    win.removeListener("resize", v.layout);
    if (!win.isDestroyed()) win.contentView.removeChildView(v.view);
    v.view.webContents.close();
  };

  const load = (view: WebContentsView, url: string) =>
    new Promise<void>((resolve, reject) => {
      const wc = view.webContents;
      const done = () => {
        wc.off("did-fail-load", fail);
        resolve();
      };
      const fail = (_e: unknown, code: number, desc: string, _url: string, isMainFrame: boolean) => {
        if (!isMainFrame || code === -3) return; // -3: aborted by a redirect
        wc.off("did-finish-load", done);
        reject(new Error(`Could not load ${url}: ${desc} — check the venue internet connection`));
      };
      wc.once("did-finish-load", done);
      wc.on("did-fail-load", fail);
      void wc.loadURL(url).catch(() => {});
    });

  ipcMain.handle("web:open", async (e, url: string) => {
    const win = fromDisplay(e);
    if (!/^https?:\/\//i.test(url)) throw new Error("Only http(s) links can be shown");
    close(win);
    const view = new WebContentsView({ webPreferences: { session: webSession, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    view.setBackgroundColor("#000000");
    view.webContents.setWindowOpenHandler(({ url: target }) => {
      if (/^https?:/i.test(target)) void view.webContents.loadURL(target);
      return { action: "deny" };
    });
    view.webContents.setAudioMuted(false);
    const layout = () => {
      const [width, height] = win.getContentSize();
      view.setBounds({ x: 0, y: 0, width: width!, height: height! });
    };
    views.set(win, { view, homeUrl: url, layout });
    win.contentView.addChildView(view);
    layout();
    win.on("resize", layout);
    await load(view, url);
  });

  ipcMain.handle("web:command", async (e, action: string, value?: number) => {
    const v = views.get(fromDisplay(e));
    if (!v) throw new Error("No website is open");
    const wc = v.view.webContents;
    // Key events are dispatched inside the page rather than as OS input: the presentation
    // window is usually not focused (the operator console is), and OS-level key presses to an
    // unfocused window are not reliably delivered. Same approach as uploaded web packages.
    const navigate = (key: "ArrowRight" | "ArrowLeft", dir: 1 | -1) =>
      wc.executeJavaScript(
        `(() => {
          const init = { key: ${JSON.stringify(key)}, code: ${JSON.stringify(key)}, keyCode: ${key === "ArrowRight" ? 39 : 37}, bubbles: true, cancelable: true };
          const t = document.activeElement || document.body || document.documentElement;
          t.dispatchEvent(new KeyboardEvent("keydown", init));
          t.dispatchEvent(new KeyboardEvent("keyup", init));
          const el = document.scrollingElement || document.documentElement;
          if (el.scrollHeight > innerHeight + 4) scrollBy({ top: ${dir} * innerHeight * 0.85, behavior: "smooth" });
        })()`,
        true,
      );
    switch (action) {
      case "next":
        await navigate("ArrowRight", 1);
        return;
      case "prev":
        await navigate("ArrowLeft", -1);
        return;
      case "home":
        return load(v.view, v.homeUrl);
      case "zoom":
        wc.setZoomFactor(Math.max(0.25, Math.min(5, value ?? 1)));
        return;
      default:
        throw new Error(`Unknown action ${action}`);
    }
  });

  ipcMain.handle("web:visible", (e, visible: boolean) => {
    views.get(fromDisplay(e))?.view.setVisible(!!visible);
  });

  ipcMain.handle("web:close", (e) => {
    close(fromDisplay(e));
  });

  // close: when a display page (re)loads it no longer knows about an open view.
  // forget: the window is gone.
  return { close, forget: (win) => views.delete(win) };
}
