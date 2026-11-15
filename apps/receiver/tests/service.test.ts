import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalStore } from "../src/localStore.ts";
import { startReceiver, type ReceiverHandle } from "../src/service/index.ts";
import { isLoopback } from "../src/service/net.ts";
import { Client, writeLocalEvent } from "./helpers.ts";

let r: ReceiverHandle;
let base: string;
let wsUrl: string;
let store: LocalStore;
let fx: Awaited<ReturnType<typeof writeLocalEvent>>;


beforeEach(async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "resonance-service-"));
  store = new LocalStore(dataDir);
  fx = await writeLocalEvent(
    store,
    [
      { name: "agenda.pdf", category: "document", mimeType: "application/pdf", content: Buffer.from("%PDF-1.4 fixture") },
      { name: "a.png", category: "image", mimeType: "image/png", content: Buffer.from("png-a") },
      { name: "b.png", category: "image", mimeType: "image/png", content: Buffer.from("png-b") },
      { name: "missing.mp4", category: "video", mimeType: "video/mp4", content: Buffer.from("x"), status: "missing" },
      { name: "clip.mp4", category: "video", mimeType: "video/mp4", content: Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)) },
    ],
    [{ title: "Gallery", fileIndexes: [1, 2, 0] }],
  );
  r = await startReceiver({ dataDir, host: "127.0.0.1", port: 0, buildWeb: false, commandTimeoutMs: 400 });
  base = r.localUrl;
  wsUrl = `ws://127.0.0.1:${r.port}/ws`;
});

afterEach(async () => {
  await r.close();
});

async function pair(): Promise<string> {
  const res = await fetch(`${base}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pin: r.pairing.pin, name: "Test tablet" }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

async function controller(token?: string) {
  const c = await Client.open(wsUrl, { type: "hello", role: "controller", token: token ?? (await pair()) });
  await c.next("welcome");
  return c;
}

async function display() {
  const d = await Client.open(wsUrl, { type: "hello", role: "display" });
  await d.next("welcome");
  return d;
}

describe("pairing and access", () => {
  it("exchanges the PIN for a token and rejects wrong PINs", async () => {
    const wrong = await fetch(`${base}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin: r.pairing.pin === "000000" ? "111111" : "000000" }),
    });
    expect(wrong.status).toBe(401);
    const token = await pair();
    expect(token).toMatch(/^rctl_/);

    expect((await fetch(`${base}/api/state`)).status).toBe(401);
    const ok = await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${token}` } });
    expect(ok.status).toBe(200);
    const ev = await fetch(`${base}/api/events/${fx.eventId}`, { headers: { authorization: `Bearer ${token}` } });
    expect(((await ev.json()) as { event: { title: string } }).event.title).toBe("Fixture Event");
  });

  it("rate limits PIN guessing", async () => {
    let last = 0;
    for (let i = 0; i < 7; i++) {
      last = (await fetch(`${base}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin: "999999" }) })).status;
    }
    expect(last).toBe(429);
  });

  it("closes controller sockets with an invalid token", async () => {
    const c = await Client.open(wsUrl, { type: "hello", role: "controller", token: "rctl_forged" });
    expect(await c.closed).toBe(4003);
  });

  it("rejects WebSocket connections from another origin", async () => {
    await expect(Client.open(wsUrl, { type: "hello", role: "display" }, { origin: "http://evil.example" })).rejects.toThrow(/403/);
  });

  it("treats only loopback addresses as local", () => {
    expect(isLoopback("127.0.0.1")).toBe(true);
    expect(isLoopback("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopback("192.168.1.20")).toBe(false);
  });

  it("serves the display page and verified files with byte ranges", async () => {
    expect((await fetch(`${base}/display`)).status).toBe(200);
    expect((await fetch(`${base}/control`)).status).toBe(200);
    const clip = fx.fileIds[4]!;
    const part = await fetch(`${base}/files/${fx.eventId}/${clip}`, { headers: { range: "bytes=10-19" } });
    expect(part.status).toBe(206);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(Buffer.from(Array.from({ length: 10 }, (_, i) => i + 10)));
    expect((await fetch(`${base}/files/${fx.eventId}/${fx.fileIds[3]}`)).status).toBe(404); // not synced
  });

  it("runs a local readiness verification for paired controllers", async () => {
    expect((await fetch(`${base}/api/events/${fx.eventId}/verify`, { method: "POST" })).status).toBe(401);
    const token = await pair();
    const res = await fetch(`${base}/api/events/${fx.eventId}/verify`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    const data = (await res.json()) as { ready: boolean; files: { displayName: string; status: string }[] };
    expect(data.ready).toBe(false);
    expect(data.files.find((f) => f.displayName === "missing.mp4")?.status).toBe("missing");
    expect(data.files.filter((f) => f.status === "synced")).toHaveLength(4);
  });

  it("refuses Sync now in offline-only mode (no platform configured)", async () => {
    const token = await pair();
    const res = await fetch(`${base}/api/sync`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(409);
    expect(r.state.receiver.platformConfigured).toBe(false);
  });

  it("gives the operator console the PIN only with a token", async () => {
    expect((await fetch(`${base}/api/operator`)).status).toBe(401);
    const token = await r.pairing.issue("Operator console");
    const res = await fetch(`${base}/api/operator`, { headers: { authorization: `Bearer ${token}` } });
    const info = (await res.json()) as { pin: string; controlUrls: string[]; qr: { url: string; svg: string }[] };
    expect(info.pin).toBe(r.pairing.pin);
    // one QR code per address, pairing in one tap
    expect(info.qr.map((q) => q.url)).toEqual(info.controlUrls);
    expect(info.qr[0]?.svg).toMatch(/^<svg[\s\S]*<\/svg>\s*$/);
  });

  it("makes a new PIN from the operator console; paired tablets stay paired", async () => {
    const op = await r.pairing.issue("Operator console");
    const tablet = await r.pairing.issue("Tablet");
    const before = r.pairing.pin;
    expect((await fetch(`${base}/api/operator/pin`, { method: "POST" })).status).toBe(401);
    const res = await fetch(`${base}/api/operator/pin`, { method: "POST", headers: { authorization: `Bearer ${op}` } });
    const info = (await res.json()) as { pin: string };
    expect(info.pin).toBe(r.pairing.pin);
    expect(info.pin).not.toBe(before);
    expect(r.pairing.verify(tablet)).toBe(true);
    expect(await r.pairing.pair(before, "Old photo")).toBeNull();
  });
});

describe("several screens", () => {
  const twoScreens = () =>
    r.setScreens([
      { id: "11", label: "EPSON", width: 1920, height: 1080, primary: false, presentation: true },
      { id: "22", label: "LED", width: 3840, height: 1080, primary: false, presentation: true },
      { id: "1", label: "Built-in", width: 1512, height: 982, primary: true, presentation: false },
    ]);
  const screenDisplay = async (screen: string) => {
    const d = await Client.open(wsUrl, { type: "hello", role: "display", screen });
    await d.next("welcome");
    return d;
  };
  /** No execute with this id reaches the display (a timed-out wait only ever matches this id). */
  const noMessage = (d: Client, id: string, ms = 250) =>
    d.next("execute", (m) => m.id === id, ms).then(
      () => false,
      () => true,
    );

  it("numbers the presentation screens and routes each command to its screen", async () => {
    twoScreens();
    expect(r.state.screens.map((x) => [x.id, x.number, x.label, x.width])).toEqual([
      ["11", 1, "Screen 1", 1920],
      ["22", 2, "Screen 2", 3840],
    ]);
    const c = await controller();
    const a = await screenDisplay("11");
    const b = await screenDisplay("22");
    expect(r.state.screens.every((x) => x.connected)).toBe(true);

    c.send({ type: "command", id: "o2", command: { type: "OPEN_FILE", eventId: fx.eventId, fileId: fx.fileIds[0], screen: "22" } });
    const exec = await b.next("execute");
    expect(exec.file?.name).toBe("agenda.pdf");
    expect(await noMessage(a, "o2")).toBe(true);
    b.send({ type: "result", id: "o2", ok: true });
    expect(await c.next("ack", (m) => m.id === "o2")).toMatchObject({ ok: true });
    b.send({ type: "status", current: { eventId: fx.eventId, fileId: fx.fileIds[0], itemId: null, name: "agenda.pdf", category: "document", page: 1, pageCount: 3, playback: "idle", position: null, duration: null, volume: null, zoom: "fit", error: null } });
    await new Promise((res) => setTimeout(res, 50));
    expect(r.state.screens[1]!.current?.name).toBe("agenda.pdf");
    expect(r.state.current).toBeNull(); // single-screen fields follow the main screen (1)

    // no screen named: the main screen
    c.send({ type: "command", id: "n1", command: { type: "NEXT" } });
    await a.next("execute", (m) => m.id === "n1");
    expect(await noMessage(b, "n1")).toBe(true);

    c.send({ type: "command", id: "x1", command: { type: "NEXT", screen: "99" } });
    expect(await c.next("ack", (m) => m.id === "x1")).toMatchObject({ ok: false, error: expect.stringMatching(/Unknown screen/) });
  });

  it("keeps a holding screen and the timer per screen", async () => {
    twoScreens();
    const c = await controller();
    const a = await screenDisplay("11");
    const b = await screenDisplay("22");
    c.send({ type: "command", id: "h1", command: { type: "SHOW_HOLDING_SCREEN", message: "Back soon", screen: "22" } });
    await b.next("execute", (m) => m.id === "h1");
    expect(r.state.screens.map((x) => x.holding.active)).toEqual([false, true]);
    expect(r.state.holding.active).toBe(false);

    c.send({ type: "command", id: "t1", command: { type: "TIMER", action: "SHOW", screen: "22" } });
    expect(await c.next("ack", (m) => m.id === "t1")).toMatchObject({ ok: true });
    for (const d of [a, b]) expect((await d.next("timer")).timer.screens).toEqual(["22"]);
    expect(r.state.timer.visible).toBe(true);

    // a screen that reconnects gets its own holding screen back
    b.ws.close();
    await new Promise((res) => setTimeout(res, 100));
    expect(r.state.screens[1]!.connected).toBe(false);
    const b2 = await Client.open(wsUrl, { type: "hello", role: "display", screen: "22" });
    const welcome = await b2.next("welcome");
    expect(welcome.state.screens.find((x) => x.id === "22")?.holding).toEqual({ active: true, message: "Back soon" });
  });

  it("fails only the commands of a screen that disconnects", async () => {
    twoScreens();
    const c = await controller();
    const a = await screenDisplay("11");
    const b = await screenDisplay("22");
    c.send({ type: "command", id: "p1", command: { type: "NEXT", screen: "22" } });
    c.send({ type: "command", id: "p2", command: { type: "NEXT", screen: "11" } });
    await b.next("execute");
    await a.next("execute");
    b.ws.close();
    expect(await c.next("ack", (m) => m.id === "p1")).toMatchObject({ ok: false, error: expect.stringMatching(/disconnected/) });
    a.send({ type: "result", id: "p2", ok: true });
    expect(await c.next("ack", (m) => m.id === "p2")).toMatchObject({ ok: true });
  });

  it("lets the operator name screens, choose a fit mode (kept across restarts) and identify them", async () => {
    twoScreens();
    const b = await screenDisplay("22");
    const op = await r.pairing.issue("Operator console");
    const post = (path: string, body: unknown) =>
      fetch(`${base}/api/screens/${path}`, { method: "POST", headers: { authorization: `Bearer ${op}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("22", { label: "LED wall", fit: "cover" })).status).toBe(200);
    const msg = await b.next("screen", (m) => m.screen.fit === "cover");
    expect(msg.screen).toMatchObject({ id: "22", number: 2, label: "LED wall", fit: "cover" });
    expect(r.state.screens[1]).toMatchObject({ label: "LED wall", fit: "cover" });
    expect((await post("22", { fit: "sideways" })).status).toBe(400);
    expect((await post("77", { fit: "cover" })).status).toBe(404);
    expect((await post("identify", {})).status).toBe(200);
    await b.next("identify");

    const { ScreenSettings } = await import("../src/service/screens.ts");
    const saved = await ScreenSettings.open(path.dirname(path.dirname(store.eventDir(fx.eventId))));
    expect(saved.get("22")).toEqual({ label: "LED wall", fit: "cover" });
  });
});

describe("command routing", () => {
  it("fails fast when no display is connected", async () => {
    const c = await controller();
    c.send({ type: "command", id: "c1", command: { type: "NEXT" } });
    expect(await c.next("ack")).toMatchObject({ id: "c1", ok: false, error: expect.stringMatching(/No display/) });
  });

  it("resolves OPEN_FILE to the verified local file, forwards it and acks after the display executes", async () => {
    const c = await controller();
    const d = await display();
    c.send({ type: "command", id: "open1", command: { type: "OPEN_FILE", eventId: fx.eventId, fileId: fx.fileIds[1], itemId: fx.itemIds[0] } });
    const exec = await d.next("execute");
    expect(exec.file).toMatchObject({ name: "a.png", category: "image", url: `/files/${fx.eventId}/${fx.fileIds[1]}` });
    // slideshow playlist = the item's images, in item order
    expect(exec.playlist!.map((f) => f.name)).toEqual(["a.png", "b.png"]);
    expect(exec.event).toEqual({ id: fx.eventId, title: "Fixture Event" });

    d.send({
      type: "status",
      current: { eventId: fx.eventId, fileId: fx.fileIds[1], itemId: fx.itemIds[0], name: "a.png", category: "image", page: 1, pageCount: 2, playback: "paused", position: null, duration: null, volume: null, zoom: "fit", error: null },
    });
    d.send({ type: "result", id: "open1", ok: true });
    expect(await c.next("ack")).toEqual({ type: "ack", id: "open1", ok: true, error: null });
    const st = await c.next("state", (m) => m.state.current !== null);
    expect(st.state.current).toMatchObject({ name: "a.png", page: 1, pageCount: 2 });
    expect(r.state.display.connected).toBe(true);
  });

  it("refuses files that are not verified locally without bothering the display", async () => {
    const c = await controller();
    const d = await display();
    c.send({ type: "command", id: "m1", command: { type: "OPEN_FILE", eventId: fx.eventId, fileId: fx.fileIds[3] } });
    expect(await c.next("ack")).toMatchObject({ ok: false, error: expect.stringMatching(/not available locally/) });
    await expect(d.next("execute", () => true, 300)).rejects.toThrow(/timeout/);
  });

  it("passes display errors back and times out silent displays", async () => {
    const c = await controller();
    const d = await display();
    c.send({ type: "command", id: "n1", command: { type: "NEXT" } });
    await d.next("execute");
    d.send({ type: "result", id: "n1", ok: false, error: "Already on the last page" });
    expect(await c.next("ack")).toMatchObject({ ok: false, error: "Already on the last page" });

    c.send({ type: "command", id: "n2", command: { type: "NEXT" } });
    await d.next("execute");
    expect(await c.next("ack", () => true, 2000)).toMatchObject({ id: "n2", ok: false, error: expect.stringMatching(/did not respond/) });
  });

  it("executes a retried command id only once", async () => {
    const c = await controller();
    const d = await display();
    c.send({ type: "command", id: "dup", command: { type: "PAUSE" } });
    c.send({ type: "command", id: "dup", command: { type: "PAUSE" } });
    await d.next("execute");
    d.send({ type: "result", id: "dup", ok: true });
    await c.next("ack");
    c.send({ type: "command", id: "dup", command: { type: "PAUSE" } });
    expect(await c.next("ack")).toMatchObject({ id: "dup", ok: true });
    await expect(d.next("execute", () => true, 300)).rejects.toThrow(/timeout/);
  });

  it("validates commands", async () => {
    const c = await controller();
    c.send({ type: "command", id: "bad", command: { type: "SET_VOLUME", volume: 7 } });
    expect(await c.next("ack")).toMatchObject({ id: "bad", ok: false, error: expect.stringMatching(/Invalid command/) });
    c.send({ type: "command", id: "bad2", command: { type: "LAUNCH_ROCKETS" } });
    expect(await c.next("ack")).toMatchObject({ id: "bad2", ok: false });
  });

  it("keeps the holding screen on the receiver so a reconnecting display restores it", async () => {
    const c = await controller();
    c.send({ type: "command", id: "h1", command: { type: "SHOW_HOLDING_SCREEN", message: "Back in 5" } });
    expect(await c.next("ack")).toMatchObject({ ok: false, error: expect.stringMatching(/when it reconnects/) });
    expect(r.state.holding).toEqual({ active: true, message: "Back in 5" });
    const d = await Client.open(wsUrl, { type: "hello", role: "display" });
    const welcome = await d.next("welcome");
    expect(welcome.state.holding).toEqual({ active: true, message: "Back in 5" });

    c.send({ type: "command", id: "h2", command: { type: "RETURN_TO_EVENT" } });
    await d.next("execute");
    d.send({ type: "result", id: "h2", ok: true });
    expect(await c.next("ack", (a) => a.id === "h2")).toMatchObject({ ok: true });
    expect(r.state.holding.active).toBe(false);
  });

  it("runs the stage timer on the receiver: acks without a display, pushes changes to the display", async () => {
    const c = await controller();
    c.send({ type: "command", id: "t1", command: { type: "TIMER", action: "SET", seconds: 600, label: "Keynote" } });
    expect(await c.next("ack", (a) => a.id === "t1")).toMatchObject({ ok: true });
    c.send({ type: "command", id: "t2", command: { type: "TIMER", action: "START" } });
    expect(await c.next("ack", (a) => a.id === "t2")).toMatchObject({ ok: true });
    expect(r.state.timer).toMatchObject({ durationSeconds: 600, running: true, visible: false, label: "Keynote" });
    const st = await c.next("state", (m) => m.state.timer.running);
    expect(st.serverTime).toBeGreaterThan(0);

    // A display connecting later gets the running timer; showing it reaches the display without an execute round trip.
    const d = await Client.open(wsUrl, { type: "hello", role: "display" });
    expect((await d.next("welcome")).state.timer.endsAt).toBe(r.state.timer.endsAt);
    c.send({ type: "command", id: "t3", command: { type: "TIMER", action: "SHOW", style: "full" } });
    expect(await c.next("ack", (a) => a.id === "t3")).toMatchObject({ ok: true });
    expect((await d.next("timer")).timer).toMatchObject({ visible: true, style: "full", running: true });

    c.send({ type: "command", id: "t4", command: { type: "TIMER", action: "SET", seconds: 0 } });
    expect(await c.next("ack", (a) => a.id === "t4")).toMatchObject({ ok: false, error: expect.stringMatching(/between/) });
  });

  it("fails in-flight commands when the display disconnects, and replaces older displays", async () => {
    const c = await controller();
    const d1 = await display();
    const d2 = await display();
    expect(await d1.closed).toBe(4002);
    c.send({ type: "command", id: "x1", command: { type: "PLAY" } });
    await d2.next("execute");
    d2.close();
    expect(await c.next("ack")).toMatchObject({ id: "x1", ok: false, error: "Display disconnected" });
    const st = await c.next("state", (m) => !m.state.display.connected);
    expect(st.state.current).toBeNull();
  });

  it("lists local events with readiness", async () => {
    expect(r.state.events).toEqual([
      expect.objectContaining({ id: fx.eventId, totalFiles: 5, syncedFiles: 4, ready: false }),
    ]);
  });
});
