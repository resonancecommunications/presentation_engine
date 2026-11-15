import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, type ElectronApplication } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Command } from "@resonance/shared";
import { LocalStore } from "../src/localStore.ts";
import { Client, writeLocalEvent } from "./helpers.ts";

/**
 * Desktop shell test: launches the real Electron app (windows hidden) and
 * checks that live links open in the native browser view and are remotely
 * controllable. Set SKIP_ELECTRON_TESTS=1 to skip (e.g. headless CI without a display).
 */

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let electronPath: string | null = null;
try {
  electronPath = createRequire(import.meta.url)("electron") as unknown as string;
} catch {
  electronPath = null;
}
const PORT = 7433;

describe.skipIf(!electronPath || !existsSync(electronPath) || process.env.SKIP_ELECTRON_TESTS === "1")("desktop shell", () => {
  let app: ElectronApplication;
  let site: http.Server;
  let siteUrl = "";
  let ctl: Client;
  let fx: Awaited<ReturnType<typeof writeLocalEvent>>;
  let n = 0;

  async function cmd(command: Command) {
    const id = `e${++n}`;
    ctl.send({ type: "command", id, command });
    return ctl.next("ack", (a) => a.id === id, 15_000);
  }

  /** Runs in Electron's main process: details of the live-link views on the presentation window. */
  const views = () =>
    app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => /\/display(\?|$)/.test(w.webContents.getURL()))!;
      return Promise.all(
        win.contentView.children.map(async (v) => {
          const wc = (v as Electron.WebContentsView).webContents;
          return {
            url: wc.getURL(),
            visible: (v as Electron.WebContentsView).getVisible(),
            count: await wc.executeJavaScript("document.getElementById('n')?.textContent ?? null"),
            zoom: wc.getZoomFactor(),
          };
        }),
      );
    });

  beforeAll(async () => {
    execFileSync("pnpm", ["build:electron"], { cwd: appDir, stdio: "ignore" });

    site = http.createServer((_req, res) =>
      res
        .writeHead(200, { "content-type": "text/html", "x-frame-options": "DENY" }) // would block an iframe
        .end(`<!doctype html><title>Live</title><body style="height:3000px"><h1 id=n>0</h1>
<script>let n=0;addEventListener('keydown',e=>{if(e.key==='ArrowRight')n++;if(e.key==='ArrowLeft')n--;document.getElementById('n').textContent=n})</script>`),
    );
    await new Promise<void>((res) => site.listen(0, "127.0.0.1", res));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;

    const dataDir = mkdtempSync(path.join(tmpdir(), "resonance-electron-"));
    fx = await writeLocalEvent(new LocalStore(dataDir), [
      { name: "Live site", category: "web_content", mimeType: "text/uri-list", content: Buffer.from(siteUrl) },
    ]);
    const env = { ...process.env } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    Object.assign(env, {
      RESONANCE_CONFIG: path.join(dataDir, "none.json"),
      RESONANCE_DATA_DIR: dataDir,
      RESONANCE_HIDE_WINDOWS: "1",
      RESONANCE_PORT: String(PORT),
      // Own profile: does not collide with a Resonance Receiver already running on this computer.
      RESONANCE_USER_DATA: path.join(dataDir, "electron-profile"),
    });
    app = await electron.launch({ executablePath: electronPath!, args: [appDir], env, timeout: 60_000 });

    for (let i = 0; i < 100; i++) {
      const ok = await fetch(`http://127.0.0.1:${PORT}/display`).then((r) => r.ok).catch(() => false);
      if (ok) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    let token = "";
    for (let i = 0; i < 50 && !token; i++) {
      token = (await readFile(path.join(dataDir, ".receiver", "operator-token"), "utf8").catch(() => "")).trim();
      if (!token) await new Promise((r) => setTimeout(r, 200));
    }
    ctl = await Client.open(`ws://127.0.0.1:${PORT}/ws`, { type: "hello", role: "controller", token });
    const welcome = await ctl.next("welcome");
    for (let i = 0; i < 50 && !welcome.state.display.connected; i++) {
      const st = await ctl.next("state", () => true, 5000).catch(() => null);
      if (st?.state.display.connected) break;
    }
  }, 120_000);

  afterAll(async () => {
    ctl?.close();
    await app?.close();
    site?.close();
  });

  it("opens a live link in the native browser view, even when the site forbids framing", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: fx.eventId, fileId: fx.fileIds[0]! })).toMatchObject({ ok: true });
    const [v] = await views();
    expect(v).toMatchObject({ url: siteUrl, visible: true, count: "0" });
  });

  it("controls the site remotely: next/previous keys, zoom, back to start", async () => {
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: true });
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: true });
    await expect.poll(async () => (await views())[0]?.count, { timeout: 5000 }).toBe("2");
    expect(await cmd({ type: "PREVIOUS" })).toMatchObject({ ok: true });
    await expect.poll(async () => (await views())[0]?.count, { timeout: 5000 }).toBe("1");
    expect(await cmd({ type: "SET_ZOOM", zoom: 1.5 })).toMatchObject({ ok: true });
    expect((await views())[0]?.zoom).toBeCloseTo(1.5);
    expect(await cmd({ type: "STOP" })).toMatchObject({ ok: true });
    await expect.poll(async () => (await views())[0]?.count, { timeout: 5000 }).toBe("0");
  });

  it("hides the website under the holding screen and restores it", async () => {
    expect(await cmd({ type: "SHOW_HOLDING_SCREEN", message: "Break" })).toMatchObject({ ok: true });
    await expect.poll(async () => (await views())[0]?.visible, { timeout: 5000 }).toBe(false);
    expect(await cmd({ type: "RETURN_TO_EVENT" })).toMatchObject({ ok: true });
    await expect.poll(async () => (await views())[0]?.visible, { timeout: 5000 }).toBe(true);
  });

  it("offers manual refresh in the app menu; reloading the display recovers by itself", async () => {
    const labels = await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()!.items.flatMap((i) => i.submenu?.items.map((s) => s.label) ?? []),
    );
    expect(labels).toEqual(expect.arrayContaining(["Sync now", "Reload display window", "Reload operator console", "Toggle display fullscreen"]));

    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()!.items.flatMap((i) => i.submenu?.items ?? []).find((s) => s.label === "Reload display window")!;
      item.click();
    });
    // The website view that was open is removed with the reload…
    await expect.poll(async () => (await views()).length, { timeout: 10_000 }).toBe(0);
    // …and the display reconnects on its own: opening a file works again.
    let ok = false;
    for (let i = 0; i < 20 && !ok; i++) {
      ok = (await cmd({ type: "OPEN_FILE", eventId: fx.eventId, fileId: fx.fileIds[0]! })).ok;
      if (!ok) await new Promise((r) => setTimeout(r, 500));
    }
    expect(ok).toBe(true);
    await expect.poll(async () => (await views()).length, { timeout: 10_000 }).toBe(1);
  });

  it("removes the view when the file is closed", async () => {
    expect(await cmd({ type: "CLOSE_FILE" })).toMatchObject({ ok: true });
    await expect.poll(async () => (await views()).length, { timeout: 5000 }).toBe(0);
  });
});
