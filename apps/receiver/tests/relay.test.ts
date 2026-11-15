import { mkdtempSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RelayMessage, RelayResult, SyncReport } from "@resonance/shared";
import { LocalStore } from "../src/localStore.ts";
import { startReceiver, type ReceiverHandle } from "../src/service/index.ts";
import { Client, writeLocalEvent } from "./helpers.ts";

const TOKEN = "rdev_relay-test";

/** Minimal stand-in for the platform's receiver API, including the relay long-poll. */
class FakePlatform {
  queue: RelayMessage[] = [];
  results: RelayResult[] = [];
  reports: SyncReport[] = [];
  heartbeats: Record<string, unknown>[] = [];
  polls = 0;
  eventListCalls = 0;
  down = false;
  server!: http.Server;
  url = "";
  private waiter: (() => void) | null = null;

  async start() {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop() {
    this.server.closeAllConnections();
    return new Promise<void>((r) => this.server.close(() => r()));
  }
  push(m: RelayMessage) {
    this.queue.push(m);
    this.waiter?.();
  }

  private async body(req: http.IncomingMessage) {
    let raw = "";
    for await (const c of req) raw += c;
    return JSON.parse(raw || "null");
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (this.down) return void res.writeHead(503).end();
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    const url = new URL(req.url!, this.url);
    const json = (d: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(d));
    switch (url.pathname) {
      case "/api/devices/me/events":
        this.eventListCalls++;
        return json({ events: [] });
      case "/api/devices/heartbeat":
        this.heartbeats.push((await this.body(req)).status);
        return json({ ok: true });
      case "/api/devices/sync-report":
        this.reports.push(await this.body(req));
        return json({ recorded: 1 });
      case "/api/devices/relay/results":
        this.results.push(await this.body(req));
        return json({ accepted: true });
      case "/api/devices/relay": {
        this.polls++;
        if (!this.queue.length) {
          await new Promise<void>((r) => {
            const t = setTimeout(r, 1000);
            this.waiter = () => (clearTimeout(t), r());
          });
          this.waiter = null;
        }
        return json({ messages: this.queue.splice(0) });
      }
      default:
        res.writeHead(404).end();
    }
  }
}

async function until<T>(fn: () => T | undefined | false, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("condition not met");
}

let platform: FakePlatform;
let r: ReceiverHandle;
let fx: Awaited<ReturnType<typeof writeLocalEvent>>;


beforeEach(async () => {
  platform = new FakePlatform();
  await platform.start();
  const dataDir = mkdtempSync(path.join(tmpdir(), "resonance-relay-"));
  fx = await writeLocalEvent(new LocalStore(dataDir), [
    { name: "agenda.pdf", category: "document", mimeType: "application/pdf", content: Buffer.from("%PDF-1.4 a") },
    { name: "gone.png", category: "image", mimeType: "image/png", content: Buffer.from("x"), status: "missing" },
  ]);
  r = await startReceiver({ dataDir, host: "127.0.0.1", port: 0, buildWeb: false, platform: { url: platform.url, token: TOKEN }, heartbeatMs: 60_000 });
});

afterEach(async () => {
  await r.close();
  await platform.stop();
});

describe("platform relay", () => {
  it("executes relayed commands through the display and posts the result back", async () => {
    const d = await Client.open(`ws://127.0.0.1:${r.port}/ws`, { type: "hello", role: "display" });
    await d.next("welcome");
    platform.push({ id: "relay-1", kind: "command", command: { type: "OPEN_FILE", eventId: fx.eventId, fileId: fx.fileIds[0]! } });
    const exec = await d.next("execute");
    expect(exec.file?.name).toBe("agenda.pdf");
    d.send({ type: "result", id: "relay-1", ok: true });
    await until(() => platform.results.find((x) => x.id === "relay-1"));
    expect(platform.results).toContainEqual({ id: "relay-1", ok: true, error: null });

    // the same id again is answered from the cache, not re-executed
    platform.push({ id: "relay-1", kind: "command", command: { type: "OPEN_FILE", eventId: fx.eventId, fileId: fx.fileIds[0]! } });
    await until(() => platform.results.filter((x) => x.id === "relay-1").length === 2);
    await expect(d.next("execute", () => true, 300)).rejects.toThrow(/timeout/);
  });

  it("reports errors such as a missing display", async () => {
    platform.push({ id: "relay-2", kind: "command", command: { type: "NEXT" } });
    const res = await until(() => platform.results.find((x) => x.id === "relay-2"));
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/No display/) });
  });

  it("runs a verify task and reports per-file status", async () => {
    platform.push({ id: "task-1", kind: "task", task: "verify", eventId: fx.eventId });
    const report = await until(() => platform.reports.find((x) => x.eventId === fx.eventId));
    expect(Object.fromEntries(report.files.map((f) => [f.fileId, f.status]))).toEqual({ [fx.fileIds[0]!]: "synced", [fx.fileIds[1]!]: "missing" });
  });

  it("sends storage in the heartbeat and a fresh heartbeat when the screen changes", async () => {
    const hb = await until(() => platform.heartbeats.find((h) => h && (h as { storage?: unknown }).storage));
    expect((hb as { storage: { writable: boolean; freeBytes: number } }).storage).toMatchObject({ writable: true, freeBytes: expect.any(Number) });
    const before = platform.heartbeats.length;
    const d = await Client.open(`ws://127.0.0.1:${r.port}/ws`, { type: "hello", role: "display" });
    await d.next("welcome");
    await until(() => platform.heartbeats.length > before && (platform.heartbeats.at(-1) as { display?: { connected: boolean } }).display?.connected);
  });

  it("syncs when asked (Sync now) and reports progress in its state", async () => {
    await until(() => platform.eventListCalls > 0 && !r.state.receiver.syncing); // start-up sync
    const before = platform.eventListCalls;
    expect((await fetch(`${r.localUrl}/api/sync`, { method: "POST" })).status).toBe(401);
    const token = await r.pairing.issue("test");
    const res = await fetch(`${r.localUrl}/api/sync`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(202);
    await until(() => platform.eventListCalls > before && !r.state.receiver.syncing && r.state.receiver.lastSyncAt);
    expect(r.state.receiver.platformConfigured).toBe(true);
  });

  it("unpairs a tablet when an administrator asks through the platform", async () => {
    const tabletToken = (await r.pairing.pair(r.pairing.pin, "Coordinator iPad"))!;
    await r.pairing.issueOperator();
    await r.pairing.issueOperator(); // re-issued at each start: only the latest is kept
    const tablet = await Client.open(`ws://127.0.0.1:${r.port}/ws`, { type: "hello", role: "controller", token: tabletToken });
    await tablet.next("welcome");
    expect(r.pairing.list().map((c) => [c.name, c.operator])).toEqual([
      ["Coordinator iPad", false],
      ["Operator console", true],
    ]);

    // the heartbeat tells the platform which tablets are paired
    await r.scheduler.heartbeat();
    const paired = platform.heartbeats.at(-1)!.paired as { id: string; name: string }[];
    const ipad = paired.find((c) => c.name === "Coordinator iPad")!;
    expect(ipad).toBeTruthy();
    expect(JSON.stringify(paired)).not.toContain("rctl_"); // no token material leaves the computer

    platform.push({ id: "unpair-1", kind: "unpair", controllerId: ipad.id });
    expect(await tablet.closed).toBe(4003); // the live connection is closed: the tablet shows the pairing view
    await until(() => platform.results.find((x) => x.id === "unpair-1"));
    expect(platform.results).toContainEqual({ id: "unpair-1", ok: true, error: null });
    expect(r.pairing.verify(tabletToken)).toBe(false);
    const res = await fetch(`${r.localUrl}/api/state`, { headers: { authorization: `Bearer ${tabletToken}` } });
    expect(res.status).toBe(401);

    // already unpaired: reported, not an error loop
    platform.push({ id: "unpair-2", kind: "unpair", controllerId: ipad.id });
    await until(() => platform.results.find((x) => x.id === "unpair-2"));
    expect(platform.results.find((x) => x.id === "unpair-2")?.ok).toBe(false);
  });

  it("answers live control from the workspace: pairs the browser once, or just gives the PIN for a QR code", async () => {
    platform.push({ id: "pair-1", kind: "pair_link" });
    await until(() => platform.results.find((x) => x.id === "pair-1"));
    const share = platform.results.find((x) => x.id === "pair-1")!;
    expect(share).toMatchObject({ ok: true, pairLink: { pin: r.pairing.pin, controlUrls: r.controlUrls() } });
    expect(share.pairLink).not.toHaveProperty("token");

    const browser = { name: "Dana · browser", id: "browser-0123456789abcdef" };
    platform.push({ id: "pair-2", kind: "pair_link", browser });
    await until(() => platform.results.find((x) => x.id === "pair-2"));
    const first = (platform.results.find((x) => x.id === "pair-2")!.pairLink as { token: string }).token;
    expect(r.pairing.verify(first)).toBe(true);

    // the same browser again: its earlier pairing is replaced, not added to
    platform.push({ id: "pair-3", kind: "pair_link", browser });
    await until(() => platform.results.find((x) => x.id === "pair-3"));
    const second = (platform.results.find((x) => x.id === "pair-3")!.pairLink as { token: string }).token;
    expect(r.pairing.verify(second)).toBe(true);
    expect(r.pairing.verify(first)).toBe(false);
    expect(r.pairing.list().filter((c) => c.name === browser.name)).toHaveLength(1);
  });

  it("recovers after a platform outage and catches up with a sync right away", async () => {
    await until(() => platform.polls > 0 && platform.eventListCalls > 0 && !r.state.receiver.syncing);
    platform.down = true;
    await until(() => !r.state.receiver.platformOnline, 5000);
    const callsWhileDown = platform.eventListCalls;
    platform.down = false;
    await until(() => platform.eventListCalls > callsWhileDown, 10_000); // not waiting for the 5-minute cycle
    platform.push({ id: "relay-3", kind: "command", command: { type: "NEXT" } });
    await until(() => platform.results.find((x) => x.id === "relay-3"), 10_000);
    expect(r.state.receiver.platformOnline).toBe(true);
  });
});
