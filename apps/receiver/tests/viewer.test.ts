import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Command, ReceiverState } from "@resonance/shared";
import { LocalStore } from "../src/localStore.ts";
import { startReceiver, type ReceiverHandle } from "../src/service/index.ts";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { makePdf, makePng, makePptx, makeWav, makeWebPackage } from "./fixtures.ts";
import { Client, writeLocalEvent } from "./helpers.ts";

/**
 * End-to-end viewer tests in a real Chromium: the display page renders each
 * content type and executes commands sent by a controller through the receiver.
 * Uses the locally installed Chrome (set CHROME_PATH to override); skipped if none.
 */

const CHROME =
  process.env.CHROME_PATH ??
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
  ].find((p) => existsSync(p));

const SHOTS = process.env.VIEWER_SCREENSHOTS;

describe.skipIf(!CHROME)("display viewer (real browser)", () => {
  let browser: Browser;
  let page: Page;
  let r: ReceiverHandle;
  let ctl: Client;
  let fx: Awaited<ReturnType<typeof writeLocalEvent>>;
  let n = 0;
  let site: http.Server;
  let siteUrl = "";
  let store: LocalStore;
  let webm: Buffer;

  async function cmd(command: Command) {
    const id = `t${++n}`;
    ctl.send({ type: "command", id, command });
    return ctl.next("ack", (a) => a.id === id, 10_000);
  }

  /** Waits until the receiver's state (as reported by the display) satisfies pred. */
  async function until(pred: (s: ReceiverState) => boolean, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (pred(r.state)) return r.state;
      await new Promise((res) => setTimeout(res, 50));
    }
    throw new Error(`state condition not met: ${JSON.stringify(r.state.current)}`);
  }

  const visible = (sel: string) => page.locator(sel).evaluate((el) => !el.classList.contains("hidden"));
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };

  beforeAll(async () => {
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });

    // Record a real 2-second WebM in the browser (no ffmpeg needed).
    const gen = await browser.newPage();
    const webmB64 = await gen.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 180;
      const g = c.getContext("2d")!;
      const rec = new MediaRecorder(c.captureStream(25), { mimeType: "video/webm" });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      const done = new Promise((res) => (rec.onstop = res));
      rec.start(100);
      const t0 = performance.now();
      await new Promise<void>((res) => {
        const tick = () => {
          const t = performance.now() - t0;
          g.fillStyle = `hsl(${(t / 10) % 360} 70% 50%)`;
          g.fillRect(0, 0, 320, 180);
          if (t < 2200) requestAnimationFrame(tick);
          else res();
        };
        tick();
      });
      rec.stop();
      await done;
      const buf = new Uint8Array(await new Blob(chunks, { type: "video/webm" }).arrayBuffer());
      let s = "";
      for (const b of buf) s += String.fromCharCode(b);
      return btoa(s);
    });
    await gen.close();

    // A stand-in "live website" on loopback.
    site = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Live</title><h1 id=t>Live site</h1>"));
    await new Promise<void>((res) => site.listen(0, "127.0.0.1", res));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;

    const dataDir = mkdtempSync(path.join(tmpdir(), "resonance-viewer-"));
    store = new LocalStore(dataDir);
    webm = Buffer.from(webmB64, "base64");
    fx = await writeLocalEvent(
      store,
      [
        { name: "Agenda.pdf", category: "document", mimeType: "application/pdf", content: makePdf(3) },
        { name: "Blue.png", category: "image", mimeType: "image/png", content: makePng(160, 90, [30, 80, 200]) },
        { name: "Red.png", category: "image", mimeType: "image/png", content: makePng(160, 90, [200, 40, 40]) },
        { name: "Intro.webm", category: "video", mimeType: "video/webm", content: Buffer.from(webmB64, "base64") },
        { name: "Walk-in.wav", category: "audio", mimeType: "audio/wav", content: makeWav(3) },
        { name: "Welcome.html", category: "web_content", mimeType: "text/html", content: Buffer.from("<!doctype html><h1 id=x>Hello venue</h1>") },
        { name: "Deck.pptx", category: "presentation", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", content: makePptx(3) },
        { name: "HTML5 deck.zip", category: "web_content", mimeType: "application/zip", content: makeWebPackage() },
        { name: "Live site", category: "web_content", mimeType: "text/uri-list", content: Buffer.from(siteUrl) },
        { name: "Old deck.ppt", category: "presentation", mimeType: "application/vnd.ms-powerpoint", content: Buffer.from([0xd0, 0xcf, 0x11, 0xe0]) },
      ],
      [{ title: "Gallery", fileIndexes: [1, 2] }],
    );
    r = await startReceiver({ dataDir, host: "127.0.0.1", port: 0, buildWeb: false });
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on("pageerror", (e) => console.error("[display]", e.message));
    await page.goto(`${r.localUrl}/display`);
    await until((s) => s.display.connected);
    ctl = await Client.open(`ws://127.0.0.1:${r.port}/ws`, { type: "hello", role: "controller", token: await r.pairing.issue("test") });
    await ctl.next("welcome");
  }, 90_000);

  afterAll(async () => {
    ctl?.close();
    await browser?.close();
    await r?.close();
    site?.close();
  });

  const ev = () => fx.eventId;
  const file = (i: number) => fx.fileIds[i]!;

  it("shows the idle screen until something is opened", async () => {
    expect(await visible("#idle")).toBe(true);
    expect(await visible("#holding")).toBe(false);
  });

  it("renders a PDF with page navigation and zoom", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(0) })).toMatchObject({ ok: true });
    await until((s) => s.current?.pageCount === 3 && s.current.page === 1);
    expect(await page.locator(".pdf-wrap canvas").evaluate((c: HTMLCanvasElement) => c.width > 0 && c.height > 0)).toBe(true);
    expect(await visible("#idle")).toBe(false);
    await shot("pdf-page1");

    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: true });
    await until((s) => s.current?.page === 2);
    expect(await cmd({ type: "SEEK", position: 3 })).toMatchObject({ ok: true });
    await until((s) => s.current?.page === 3);
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: false, error: "Already on the last page" });
    expect(await cmd({ type: "SET_ZOOM", zoom: 1.5 })).toMatchObject({ ok: true });
    await until((s) => s.current?.zoom === 1.5);
    await shot("pdf-page3-zoom");
    expect(await cmd({ type: "PLAY" })).toMatchObject({ ok: false, error: expect.stringMatching(/not available for PDF/) });
  });

  it("shows images and runs a slideshow over the item's images", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(1), itemId: fx.itemIds[0] })).toMatchObject({ ok: true });
    await until((s) => s.current?.name === "Blue.png" && s.current.pageCount === 2);
    expect(await page.locator("#stage img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(160);
    await shot("image-blue");
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: true });
    await until((s) => s.current?.page === 2 && s.current.name === "Red.png");
    expect(await cmd({ type: "PLAY", intervalSeconds: 1 })).toMatchObject({ ok: true });
    await until((s) => s.current?.playback === "playing");
    await until((s) => s.current?.page === 1, 4000); // advanced (wrapped) automatically
    expect(await cmd({ type: "PAUSE" })).toMatchObject({ ok: true });
    await until((s) => s.current?.playback === "paused");
  });

  it("plays video with pause, seek, volume and stop", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(3), autoplay: true })).toMatchObject({ ok: true });
    await until((s) => s.current?.category === "video" && s.current.playback === "playing");
    expect(r.state.current!.duration === null || r.state.current!.duration > 1).toBe(true);
    await shot("video-playing");
    expect(await cmd({ type: "PAUSE" })).toMatchObject({ ok: true });
    await until((s) => s.current?.playback === "paused");
    expect(await cmd({ type: "SEEK", position: 1 })).toMatchObject({ ok: true });
    await until((s) => Math.abs((s.current?.position ?? 0) - 1) < 0.3);
    expect(await cmd({ type: "SET_VOLUME", volume: 0.5 })).toMatchObject({ ok: true });
    await until((s) => s.current?.volume === 0.5);
    expect(await cmd({ type: "RESUME" })).toMatchObject({ ok: true });
    await until((s) => s.current?.playback === "playing");
    expect(await cmd({ type: "STOP" })).toMatchObject({ ok: true });
    await until((s) => s.current?.playback === "stopped" && s.current.position === 0);
  });

  it("holding screen covers content and pauses video; return restores it", async () => {
    await cmd({ type: "PLAY" });
    await until((s) => s.current?.playback === "playing");
    expect(await cmd({ type: "SHOW_HOLDING_SCREEN", message: "We will be right back" })).toMatchObject({ ok: true });
    expect(await visible("#holding")).toBe(true);
    expect(await page.locator("#holding-message").textContent()).toBe("We will be right back");
    await until((s) => s.current?.playback === "paused");
    await shot("holding");
    expect(await cmd({ type: "RETURN_TO_EVENT" })).toMatchObject({ ok: true });
    expect(await visible("#holding")).toBe(false);
  });

  it("stage timer: hidden until shown, counts down in a corner or full screen, keeps running while hidden", async () => {
    expect(await visible("#timer")).toBe(false);
    expect(await cmd({ type: "TIMER", action: "SET", seconds: 90, label: "Keynote" })).toMatchObject({ ok: true });
    expect(await cmd({ type: "TIMER", action: "START" })).toMatchObject({ ok: true });
    expect(await visible("#timer")).toBe(false); // running but hidden

    expect(await cmd({ type: "TIMER", action: "SHOW" })).toMatchObject({ ok: true });
    await page.locator("#timer.corner:not(.hidden)").waitFor();
    expect(await page.locator("#timer-label").textContent()).toBe("Keynote");
    const first = await page.locator("#timer-time").textContent();
    expect(first).toMatch(/^1:(30|29|28)$/);
    await page.waitForFunction((t) => document.querySelector("#timer-time")!.textContent !== t, first, { timeout: 3000 });
    await shot("timer-corner");

    // any corner; the box stays inside the screen
    expect(await page.locator("#timer.pos-top-right").count()).toBe(1);
    expect(await cmd({ type: "TIMER", action: "UPDATE", corner: "bottom-left" })).toMatchObject({ ok: true });
    await page.locator("#timer.corner.pos-bottom-left").waitFor();
    const box = (await page.locator("#timer").boundingBox())!;
    const vp = page.viewportSize()!;
    expect(box.x).toBeLessThan(vp.width / 2);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    expect(box.y).toBeGreaterThan(vp.height / 2);
    await shot("timer-corner-bottom-left");
    expect(await cmd({ type: "TIMER", action: "UPDATE", corner: "top-right" })).toMatchObject({ ok: true });

    expect(await cmd({ type: "TIMER", action: "UPDATE", style: "full" })).toMatchObject({ ok: true });
    await page.locator("#timer.full:not(.hidden)").waitFor();
    await shot("timer-full");

    expect(await cmd({ type: "TIMER", action: "HIDE" })).toMatchObject({ ok: true });
    expect(await visible("#timer")).toBe(false);
    expect(r.state.timer.running).toBe(true);

    // last minute and overtime are coloured
    expect(await cmd({ type: "TIMER", action: "ADJUST", seconds: -120 })).toMatchObject({ ok: true });
    expect(await cmd({ type: "TIMER", action: "SHOW", style: "corner" })).toMatchObject({ ok: true });
    await page.locator("#timer.over").waitFor();
    expect(await page.locator("#timer-time").textContent()).toMatch(/^-0:\d\d$/);
    expect(await cmd({ type: "TIMER", action: "RESET" })).toMatchObject({ ok: true });
    expect(await page.locator("#timer-time").textContent()).toBe("1:30");
    expect(await cmd({ type: "TIMER", action: "HIDE" })).toMatchObject({ ok: true });
  });

  it("keeps audio playing under the holding screen", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(4), autoplay: true })).toMatchObject({ ok: true });
    await until((s) => s.current?.category === "audio" && s.current.playback === "playing");
    await shot("audio");
    await cmd({ type: "SHOW_HOLDING_SCREEN" });
    await new Promise((res) => setTimeout(res, 300));
    expect(r.state.current?.playback).toBe("playing");
    await cmd({ type: "RETURN_TO_EVENT" });
  });

  it("shows uploaded HTML in a sandboxed frame", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(5) })).toMatchObject({ ok: true });
    const frame = page.locator("iframe.web-frame");
    expect(await frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-pointer-lock");
    expect(await page.frameLocator("iframe.web-frame").locator("#x").textContent()).toBe("Hello venue");
    // the injected helper answers remote navigation
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: true });
  });

  it("renders PowerPoint slides in the browser with navigation and zoom", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(6) })).toMatchObject({ ok: true });
    await until((s) => s.current?.category === "presentation" && s.current.pageCount === 3 && s.current.page === 1);
    await page.locator(".pptx-wrap", { hasText: "Slide 1" }).waitFor();
    await shot("pptx-slide1");
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: true });
    await until((s) => s.current?.page === 2);
    await page.locator(".pptx-wrap", { hasText: "Slide 2" }).waitFor();
    expect(await cmd({ type: "SEEK", position: 3 })).toMatchObject({ ok: true });
    await page.locator(".pptx-wrap", { hasText: "Slide 3" }).waitFor();
    await shot("pptx-slide3");
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: false, error: "Already on the last slide" });
    expect(await cmd({ type: "SET_ZOOM", zoom: 1.25 })).toMatchObject({ ok: true });
    await until((s) => s.current?.zoom === 1.25);
    expect(await cmd({ type: "PLAY" })).toMatchObject({ ok: false });
  });

  it("explains that legacy .ppt files must be converted", async () => {
    const ack = await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(9) });
    expect(ack).toMatchObject({ ok: false, error: expect.stringMatching(/not a \.pptx file/) });
    expect(await visible("#idle")).toBe(true);
    await until((s) => s.current === null);
  });

  it("runs a ZIP web package with remote navigation", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(7) })).toMatchObject({ ok: true });
    const frame = page.frameLocator("iframe.web-frame");
    expect(await page.locator("iframe.web-frame").getAttribute("src")).toMatch(/\/web\/.+\/site\/index\.html$/);
    await frame.locator("#data", { hasText: "package data ok" }).waitFor(); // fetched its own JSON from the sandbox
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: true });
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: true });
    await frame.locator("#n", { hasText: "2" }).waitFor();
    expect(await cmd({ type: "PREVIOUS" })).toMatchObject({ ok: true });
    await frame.locator("#n", { hasText: "1" }).waitFor();
    await new Promise((res) => setTimeout(res, 300)); // let the out-of-process frame repaint before capturing
    await shot("web-package");
    expect(await cmd({ type: "STOP" })).toMatchObject({ ok: true }); // back to the start page
    await frame.locator("#n", { hasText: "0" }).waitFor();
  });

  it("shows a live link in a frame in plain-browser mode, without remote navigation", async () => {
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(8) })).toMatchObject({ ok: true });
    expect(await page.locator("iframe.web-frame").getAttribute("src")).toBe(siteUrl);
    expect(await page.frameLocator("iframe.web-frame").locator("#t").textContent()).toBe("Live site");
    expect(await cmd({ type: "NEXT" })).toMatchObject({ ok: false, error: expect.stringMatching(/desktop app/) });
  });

  it("closes content back to the idle screen", async () => {
    await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(0) });
    await until((s) => s.current?.category === "document");
    expect(await cmd({ type: "CLOSE_FILE" })).toMatchObject({ ok: true });
    await until((s) => s.current === null);
    expect(await visible("#idle")).toBe(true);
    expect(await page.locator("#idle-title").textContent()).toBe("Fixture Event");
    await shot("idle");
  });

  it("plays the transition video when the program item changes, with the next file opening underneath", async () => {
    // The event's transition (as sync stores it): in the manifest and at _transition/<sha256>.webm
    const m = (await store.readManifest(ev()))!;
    const sha256 = createHash("sha256").update(webm).digest("hex");
    const transition = { id: randomUUID(), mimeType: "video/webm", sizeBytes: webm.length, sha256, downloadUrl: "/api/transitions/x/content" };
    await store.writeManifest(ev(), { ...m, transition });
    const tPath = store.transitionPath(ev(), transition);
    mkdirSync(path.dirname(tPath), { recursive: true });
    writeFileSync(tPath, webm);
    // Item ids this screen has not shown yet (earlier tests opened the fixture's items).
    const gallery = randomUUID();
    const transitioning = () => r.state.screens.some((x) => x.transitioning);
    try {
      // a new item: transition first, the image opens underneath, then shows
      expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(1), itemId: gallery })).toMatchObject({ ok: true });
      await until(() => transitioning());
      expect(await visible("#transition")).toBe(true);
      expect(r.state.current?.name).toBe("Blue.png"); // already open underneath
      await shot("transition");
      await until(() => !transitioning(), 8000);
      expect(await visible("#transition")).toBe(false);

      // another file of the same item: no transition
      expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(2), itemId: gallery })).toMatchObject({ ok: true });
      await until((s) => s.current?.name === "Red.png");
      expect(await visible("#transition")).toBe(false);

      // a file without an item (opened from the file list): no transition
      expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(0) })).toMatchObject({ ok: true });
      await until((s) => s.current?.category === "document");
      expect(await visible("#transition")).toBe(false);

      // the next item: the transition plays; any command cuts it short
      expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(1), itemId: randomUUID() })).toMatchObject({ ok: true });
      await until(() => transitioning());
      expect(await cmd({ type: "SHOW_HOLDING_SCREEN" })).toMatchObject({ ok: true });
      await until(() => !transitioning(), 2000);
      expect(await visible("#transition")).toBe(false);
      await cmd({ type: "RETURN_TO_EVENT" });
      await cmd({ type: "CLOSE_FILE" });
    } finally {
      await store.writeManifest(ev(), { ...m, transition: null });
    }
  });

  it("tablet control app: pair with PIN, open a file, turn pages, holding screen", async () => {
    const tablet = await browser.newPage({ viewport: { width: 820, height: 1180 } }); // iPad-sized
    await tablet.goto(`${r.localUrl}/control`);
    await tablet.fill('input[inputmode="numeric"]', r.pairing.pin);
    await tablet.fill('input[type="text"]', "Test iPad");
    await tablet.click('button[type="submit"]');
    await tablet.getByText("Receiver connected").waitFor();
    await tablet.getByText("Display ready").waitFor();
    await tablet.getByRole("button", { name: "System", exact: true }).click();
    await tablet.getByText(/Offline-only mode/).waitFor(); // no platform configured in this test
    await tablet.getByRole("button", { name: "Program", exact: true }).click();

    await tablet.getByRole("button", { name: "Blue.png" }).click();
    await until((s) => s.current?.name === "Blue.png");
    await tablet.getByRole("button", { name: "Next", exact: true }).click();
    // the slideshow's current image is reported (and highlighted on the tablet)
    await until((s) => s.current?.name === "Red.png" && s.current.page === 2);
    await tablet.getByText("Image 2/2").waitFor();
    await tablet.locator(".file-btn.active", { hasText: "Red.png" }).waitFor();
    if (SHOTS) await tablet.screenshot({ path: path.join(SHOTS, "control-tablet.png"), fullPage: true });

    await tablet.fill('input[placeholder^="Optional message"]', "Short break");
    await tablet.getByRole("button", { name: "SHOW HOLDING SCREEN" }).click();
    await until((s) => s.holding.active && s.holding.message === "Short break");
    expect(await visible("#holding")).toBe(true);
    await tablet.getByRole("button", { name: "Return to event" }).click();
    await until((s) => !s.holding.active);

    // stage timer from the tablet
    const card = tablet.getByTestId("timer-card");
    await card.getByRole("button", { name: "10 min" }).click();
    await until((s) => s.timer.durationSeconds === 600);
    await card.getByRole("button", { name: "Start", exact: true }).click();
    await until((s) => s.timer.running);
    await card.getByRole("button", { name: "SHOW ON PROJECTOR" }).click();
    await until((s) => s.timer.visible);
    await page.locator("#timer:not(.hidden)").waitFor();
    await card.getByText("On the projector", { exact: true }).waitFor();
    await card.locator("[data-timer]", { hasText: /^(10:00|9:5\d)$/ }).waitFor();
    await card.getByRole("button", { name: "Full screen" }).click();
    await until((s) => s.timer.style === "full");
    if (SHOTS) await tablet.screenshot({ path: path.join(SHOTS, "control-timer.png"), fullPage: true });
    await card.getByRole("button", { name: "Hide from projector" }).click();
    await until((s) => !s.timer.visible);
    expect(await visible("#timer")).toBe(false);

    // appearance: light by default like every portal; dark chosen per device and kept across reloads
    expect(await tablet.evaluate(() => document.body.classList.contains("theme-dark"))).toBe(false);
    await tablet.getByRole("button", { name: "System", exact: true }).click();
    // only an administrator can unpair a tablet (from the platform)
    expect(await tablet.getByRole("button", { name: /unpair/i }).count()).toBe(0);
    await tablet.getByText(/ask an administrator/).waitFor();
    await tablet.getByRole("button", { name: "Dark", exact: true }).click();
    expect(await tablet.evaluate(() => document.body.classList.contains("theme-dark"))).toBe(true);
    if (SHOTS) await tablet.screenshot({ path: path.join(SHOTS, "control-system.png"), fullPage: true });

    // the token and the theme survive a reload (stored on the tablet)
    await tablet.reload();
    await tablet.getByText("Receiver connected").waitFor();
    expect(await tablet.evaluate(() => document.body.classList.contains("theme-dark"))).toBe(true);
    await tablet.evaluate(() => localStorage.removeItem("resonance.theme"));
    await tablet.close();
  });

  it("pairs a tablet from the operator console's QR code (PIN in the link)", async () => {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await phone.goto(`${r.localUrl}/control#pin=${r.pairing.pin}`);
    expect(await phone.inputValue('input[inputmode="numeric"]')).toBe(r.pairing.pin);
    expect(new URL(phone.url()).hash).toBe(""); // the PIN does not stay in the address bar
    await phone.getByText(/filled in from the QR code/).waitFor();
    await phone.click('button[type="submit"]');
    await phone.getByText("Receiver connected").waitFor();
    await phone.close();
  });

  it("several screens: each shows its own file, with its own fit mode; the tablet picks the screen", async () => {
    // A wide second screen (an LED wall), as the desktop app opens one window per screen.
    const side = await browser.newPage({ viewport: { width: 1600, height: 450 } });
    await side.goto(`${r.localUrl}/display?screen=side`);
    await until((s) => s.screens.some((x) => x.id === "side" && x.connected));
    expect(r.state.screens.map((x) => [x.id, x.number, x.label])).toEqual([
      ["main", 1, "Screen 1"],
      ["side", 2, "Screen 2"],
    ]);

    expect(await cmd({ type: "CLOSE_FILE" })).toMatchObject({ ok: true }); // screen 1 (main) back to the event screen
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(2), screen: "side" })).toMatchObject({ ok: true });
    await until((s) => s.screens[1]!.current?.name === "Red.png");
    // the display reports its new state shortly after acknowledging (throttled)
    await until((s) => s.screens[0]!.current === null);
    expect(await visible("#idle")).toBe(true);
    await side.locator("#stage img").waitFor();

    // fit mode for the LED wall: fill (crop), applied to the open image at once
    const op = await r.pairing.issue("Operator console");
    const post = (p: string, body: unknown) =>
      fetch(`${r.localUrl}/api/screens/${p}`, { method: "POST", headers: { authorization: `Bearer ${op}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("side", { fit: "cover", label: "LED wall" })).status).toBe(200);
    await side.waitForFunction(() => document.body.dataset.fit === "cover");
    expect(await side.locator("#stage img").evaluate((i) => getComputedStyle(i).objectFit)).toBe("cover");
    expect(await page.evaluate(() => document.body.dataset.fit)).toBe("contain");
    expect((await post("identify", {})).status).toBe(200);
    await side.locator("#identify:not(.hidden)", { hasText: "LED wall" }).waitFor();
    if (SHOTS) await side.screenshot({ path: path.join(SHOTS, "screen2-identify.png") });

    // the tablet: a switcher above the stage; files open on the chosen screen
    const tablet = await browser.newPage({ viewport: { width: 1180, height: 820 } });
    await tablet.goto(`${r.localUrl}/control#pin=${r.pairing.pin}`);
    await tablet.click('button[type="submit"]');
    await tablet.getByText("Receiver connected").waitFor();
    await tablet.getByRole("button", { name: "Program", exact: true }).click();
    await tablet.locator(".screen-switch button").nth(1).waitFor();
    await tablet.getByRole("button", { name: /2 · LED wall/ }).click();
    await tablet.getByRole("button", { name: "Blue.png" }).first().click();
    await until((s) => s.screens[1]!.current?.name === "Blue.png");
    await tablet.getByRole("button", { name: "Show on LED wall" }).click();
    await until((s) => s.timer.screens.includes("side"));
    await side.locator("#timer:not(.hidden)").waitFor();
    expect(await visible("#timer")).toBe(false); // not on screen 1
    if (SHOTS) await tablet.screenshot({ path: path.join(SHOTS, "control-two-screens.png"), fullPage: true });
    expect(await cmd({ type: "TIMER", action: "HIDE", screen: "side" })).toMatchObject({ ok: true });
    await tablet.close();

    await side.close();
    await until((s) => !s.screens.find((x) => x.id === "side")?.connected);
  });

  it("reconnects after the display page reloads", async () => {
    expect(await cmd({ type: "TIMER", action: "SHOW" })).toMatchObject({ ok: true });
    await page.reload();
    await until((s) => s.display.connected);
    await page.locator("#timer:not(.hidden)").waitFor(); // restored from the receiver
    expect(await cmd({ type: "TIMER", action: "HIDE" })).toMatchObject({ ok: true });
    expect(await cmd({ type: "OPEN_FILE", eventId: ev(), fileId: file(1) })).toMatchObject({ ok: true });
  });
});
