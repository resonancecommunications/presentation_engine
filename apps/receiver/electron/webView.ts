import { ipcMain, session, WebContentsView, type BrowserWindow } from "electron";

/**
 * Live website view for the presentation window. A WebContentsView layered
 * over the display page, in its own session (no access to receiver storage),
 * with all permission requests (camera, location, notifications…) denied and
 * pop-ups opened in place. Driven by the display page through the preload bridge.
 */
export function installWebView(getWindow: () => BrowserWindow | null): void {
  let view: WebContentsView | null = null;
  let homeUrl = "";
  const webSession = session.fromPartition("persist:resonance-web");
  webSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  const fromDisplay = (e: Electron.IpcMainInvokeEvent) => {
    const win = getWindow();
    if (!win || e.sender !== win.webContents) throw new Error("Not allowed");
    return win;
  };

  const layout = () => {
    const win = getWindow();
    if (!win || !view) return;
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width: width!, height: height! });
  };

  const close = () => {
    if (!view) return;
    getWindow()?.contentView.removeChildView(view);
    view.webContents.close();
    view = null;
  };

  const load = (url: string) =>
    new Promise<void>((resolve, reject) => {
      const wc = view!.webContents;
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
    close();
    homeUrl = url;
    view = new WebContentsView({ webPreferences: { session: webSession, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    view.setBackgroundColor("#000000");
    view.webContents.setWindowOpenHandler(({ url: target }) => {
      if (/^https?:/i.test(target)) void view?.webContents.loadURL(target);
      return { action: "deny" };
    });
    view.webContents.setAudioMuted(false);
    win.contentView.addChildView(view);
    layout();
    win.removeListener("resize", layout);
    win.on("resize", layout);
    await load(url);
  });

  ipcMain.handle("web:command", async (e, action: string, value?: number) => {
    fromDisplay(e);
    if (!view) throw new Error("No website is open");
    const wc = view.webContents;
    const press = (keyCode: string) => {
      wc.sendInputEvent({ type: "keyDown", keyCode });
      wc.sendInputEvent({ type: "keyUp", keyCode });
    };
    switch (action) {
      case "next":
        press("Right");
        await wc.executeJavaScript("window.scrollBy({top: innerHeight * 0.85, behavior: 'smooth'})", true).catch(() => {});
        return;
      case "prev":
        press("Left");
        await wc.executeJavaScript("window.scrollBy({top: -innerHeight * 0.85, behavior: 'smooth'})", true).catch(() => {});
        return;
      case "home":
        return load(homeUrl);
      case "zoom":
        wc.setZoomFactor(Math.max(0.25, Math.min(5, value ?? 1)));
        return;
      default:
        throw new Error(`Unknown action ${action}`);
    }
  });

  ipcMain.handle("web:visible", (e, visible: boolean) => {
    fromDisplay(e);
    view?.setVisible(!!visible);
  });

  ipcMain.handle("web:close", (e) => {
    fromDisplay(e);
    close();
  });
}
