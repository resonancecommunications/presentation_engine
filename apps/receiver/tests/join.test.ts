import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startReceiver, type ReceiverHandle } from "../src/service/index.ts";
import { lanAddresses } from "../src/service/net.ts";
import { discoverJoinable } from "../src/service/discovery.ts";

const EVENT = { id: "7d0e2a52-1f6e-4c39-9a51-5d3c0f0b8a11", title: "Annual Gala", startsAt: "2026-12-01T09:00:00.000Z", venue: "Hall A" };
const PIN = "482913";
const DEVICE_EVENT = { id: EVENT.id, title: EVENT.title, startsAt: EVENT.startsAt, endsAt: "2026-12-01T17:00:00.000Z", status: "ready" };
const MANIFEST = {
  manifestVersion: 1,
  revision: "r1",
  generatedAt: "2026-11-16T09:00:00.000Z",
  event: { id: EVENT.id, title: EVENT.title, venue: EVENT.venue, startsAt: EVENT.startsAt, endsAt: DEVICE_EVENT.endsAt, status: "ready" },
  items: [],
  files: [],
};

/** Stand-in for a platform: join endpoints plus the device API a joined receiver calls. */
class FakePlatform {
  server!: http.Server;
  url = "";
  joins: Record<string, unknown>[] = [];
  heartbeatTokens: string[] = [];
  eventListTokens: string[] = [];
  devices = 0;
  /** "revoked": the device API refuses the token like the platform does; "down": a server error. */
  mode: "ok" | "revoked" | "down" = "ok";
  /** Whether this computer is on the event (joining assigns it; leaving or staff removal takes it off). */
  assigned = false;
  leaves: string[] = [];

  async start() {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop() {
    this.server.closeAllConnections();
    return new Promise<void>((r) => this.server.close(() => r()));
  }
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let raw = "";
    for await (const c of req) raw += c;
    const json = (status: number, d: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(d));
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const pathname = new URL(req.url!, this.url).pathname;
    if (pathname.startsWith("/api/devices/") && this.mode === "revoked") return json(401, { error: { code: "invalid_device_token", message: "Unknown or revoked device token" } });
    if (pathname.startsWith("/api/devices/") && this.mode === "down") return json(503, { error: { code: "unavailable", message: "Down for maintenance" } });
    switch (new URL(req.url!, this.url).pathname) {
      case "/api/join/events":
        return json(200, { name: "Office platform", events: [EVENT] });
      case "/api/join": {
        const body = JSON.parse(raw);
        this.joins.push(body);
        if (body.pin !== PIN) return json(401, { error: { code: "wrong_pin", message: "Wrong PIN" } });
        this.assigned = true;
        // Rejoining with a known token keeps the device (no new token).
        if (body.deviceToken) return json(200, { device: { id: "d1", name: "Stage MacBook" }, token: null, event: EVENT });
        this.devices++;
        return json(200, { device: { id: "d1", name: body.computerName }, token: "rdev_joined-token", event: EVENT });
      }
      case "/api/devices/me/events":
        this.eventListTokens.push(token);
        return json(200, { events: this.assigned ? [DEVICE_EVENT] : [] });
      case `/api/devices/me/events/${EVENT.id}`:
        return this.assigned ? json(200, { event: DEVICE_EVENT }) : json(403, { error: { code: "forbidden", message: "This device is not on the event" } });
      case `/api/events/${EVENT.id}/manifest`:
        return this.assigned ? json(200, MANIFEST) : json(403, { error: { code: "forbidden", message: "This device is not assigned to the event" } });
      case "/api/devices/sync-report":
        return json(200, { recorded: 0 });
      case "/api/devices/me/leave":
        this.leaves.push(JSON.parse(raw).eventId);
        this.assigned = false;
        return json(200, { left: true });
      case "/api/devices/heartbeat":
        this.heartbeatTokens.push(token);
        return json(200, { ok: true });
      case "/api/devices/relay":
        await new Promise((r) => setTimeout(r, 200));
        return json(200, { messages: [] });
      default:
        return json(404, {});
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
let configFile: string;
let dataDir: string;
let op: string;

beforeEach(async () => {
  platform = new FakePlatform();
  await platform.start();
  const dir = mkdtempSync(path.join(tmpdir(), "resonance-join-"));
  configFile = path.join(dir, "receiver.json");
  dataDir = path.join(dir, "data");
  r = await startReceiver({
    dataDir,
    host: "0.0.0.0",
    port: 0,
    buildWeb: false,
    configFile,
    heartbeatMs: 60_000,
    browsePlatforms: async () => [{ url: platform.url, name: "Office platform" }],
  });
  op = await r.pairing.issueOperator();
});

afterEach(async () => {
  await r.close();
  await platform.stop();
});

const local = (p: string, init: RequestInit = {}) =>
  fetch(`${r.localUrl}${p}`, { ...init, headers: { authorization: `Bearer ${op}`, "content-type": "application/json", ...(init.headers ?? {}) } });

describe("joining an event from the desktop app", () => {
  it("lists events found on the local network, then joins with the PIN and connects without a restart", async () => {
    expect(r.state.receiver.platformConfigured).toBe(false);
    const found = (await (await local("/api/join/discover")).json()) as { computerName: string; platforms: { url: string; local: boolean; events: { title: string }[] }[] };
    expect(found.computerName).toBeTruthy();
    expect(found.platforms).toEqual([{ url: platform.url, name: "Office platform", local: true, events: [EVENT] }]);

    const wrong = await local("/api/join", { method: "POST", body: JSON.stringify({ platformUrl: platform.url, eventId: EVENT.id, pin: "000000", computerName: "Stage MacBook" }) });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as { error: string }).error).toMatch(/Wrong PIN/);
    expect(r.state.receiver.platformConfigured).toBe(false);

    const ok = await local("/api/join", { method: "POST", body: JSON.stringify({ platformUrl: platform.url, eventId: EVENT.id, pin: PIN, computerName: "Stage MacBook" }) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ device: { id: "d1", name: "Stage MacBook" }, event: EVENT }); // the token stays on the computer
    expect(r.state.receiver).toMatchObject({ platformConfigured: true, platformUrl: platform.url, deviceName: "Stage MacBook", joinedEvent: { id: EVENT.id, title: EVENT.title } });

    // connected right away: it syncs and sends heartbeats with the new token
    await until(() => platform.eventListTokens.includes("rdev_joined-token") && platform.heartbeatTokens.includes("rdev_joined-token"));

    // saved for the next launch (token file readable only by this user)
    const saved = JSON.parse(readFileSync(configFile, "utf8"));
    expect(saved).toMatchObject({ platformUrl: platform.url, deviceToken: "rdev_joined-token", joinedEvent: { id: EVENT.id } });

    // joining again (another event, same platform) reuses this computer's device
    await local("/api/join", { method: "POST", body: JSON.stringify({ platformUrl: platform.url, eventId: EVENT.id, pin: PIN, computerName: "Stage MacBook" }) });
    expect(platform.joins.at(-1)).toMatchObject({ deviceToken: "rdev_joined-token" });
    expect(platform.devices).toBe(1);
  });

  it("is available only on the presentation computer, with the operator's token", async () => {
    expect((await fetch(`${r.localUrl}/api/join/discover`)).status).toBe(401);
    const tablet = (await r.pairing.pair(r.pairing.pin, "Tablet"))!;
    const lan = lanAddresses()[0];
    if (!lan) return; // no network interface in this environment
    const remote = await fetch(`http://${lan}:${r.port}/api/join/discover`, { headers: { authorization: `Bearer ${tablet}` } });
    expect(remote.status).toBe(403);
  });

  it("adds the built-in and typed platform addresses, and skips ones that do not answer", async () => {
    const platforms = await discoverJoinable({
      builtIn: "http://127.0.0.1:9/",
      typed: platform.url + "/",
      browse: async () => [],
    });
    expect(platforms.find((p) => p.url === platform.url)).toMatchObject({ local: false, name: "Office platform", events: [EVENT] });
    expect(platforms.find((p) => p.url === "http://127.0.0.1:9")).toMatchObject({ events: [], error: expect.any(String) });
  });
});

describe("a computer revoked by an administrator", () => {
  const joinNow = () => local("/api/join", { method: "POST", body: JSON.stringify({ platformUrl: platform.url, eventId: EVENT.id, pin: PIN, computerName: "Stage MacBook" }) });
  const eventDir = () => path.join(dataDir, "Events", EVENT.id);
  function storeEventFiles() {
    mkdirSync(eventDir(), { recursive: true });
    writeFileSync(path.join(eventDir(), "keynote.pdf"), "slides");
  }

  it("deletes its event files, unpairs its tablets, forgets the platform and asks to join again", async () => {
    expect((await joinNow()).status).toBe(200);
    await until(() => platform.heartbeatTokens.includes("rdev_joined-token"));
    storeEventFiles();
    const tablet = (await r.pairing.pair(r.pairing.pin, "Stage tablet"))!;
    expect(r.pairing.verify(tablet)).toBe(true);

    platform.mode = "revoked";
    await r.scheduler.syncAll();
    await until(() => r.state.receiver.removed && !existsSync(eventDir()));

    expect(r.state.receiver).toMatchObject({ platformConfigured: false, platformUrl: null, joinedEvent: null, removed: { platformUrl: platform.url } });
    expect(r.pairing.verify(tablet)).toBe(false); // tablets pair again after it rejoins
    expect(r.pairing.verify(op)).toBe(true); // the operator console stays
    await until(() => !JSON.parse(readFileSync(configFile, "utf8")).deviceToken);
    expect(JSON.parse(readFileSync(configFile, "utf8"))).toEqual({ dataDir });

    // it stops calling the platform with the revoked token
    const calls = platform.heartbeatTokens.length + platform.eventListTokens.length;
    await new Promise((res) => setTimeout(res, 400));
    expect(platform.heartbeatTokens.length + platform.eventListTokens.length).toBe(calls);

    // rejoining registers it again, as a new computer, and clears the notice
    platform.mode = "ok";
    expect((await joinNow()).status).toBe(200);
    expect(platform.joins.at(-1)).not.toHaveProperty("deviceToken");
    expect(r.state.receiver).toMatchObject({ platformConfigured: true, removed: null });
  });

  it("learns it was revoked from the relay as well", async () => {
    expect((await joinNow()).status).toBe(200);
    storeEventFiles();
    platform.mode = "revoked"; // the next relay poll is refused
    await until(() => r.state.receiver.removed && !existsSync(eventDir()));
  });

  it("keeps its files when the platform is only unreachable", async () => {
    expect((await joinNow()).status).toBe(200);
    storeEventFiles();
    platform.mode = "down";
    await r.scheduler.syncAll();
    await new Promise((res) => setTimeout(res, 400));
    expect(r.state.receiver).toMatchObject({ platformConfigured: true, platformOnline: false, removed: null });
    expect(existsSync(eventDir())).toBe(true);
  });
});

describe("leaving an event", () => {
  const joinNow = () => local("/api/join", { method: "POST", body: JSON.stringify({ platformUrl: platform.url, eventId: EVENT.id, pin: PIN, computerName: "Stage MacBook" }) });
  const eventDir = () => path.join(dataDir, "Events", EVENT.id);

  it("the desktop app leaves: the platform takes it off, its files are deleted, it asks to join again", async () => {
    expect((await joinNow()).status).toBe(200);
    await until(() => existsSync(path.join(eventDir(), "manifest.json")) && r.state.receiver.assignedEvents === 1);

    expect((await fetch(`${r.localUrl}/api/join/leave`, { method: "POST" })).status).toBe(401); // operator console only
    const res = await local("/api/join/leave", { method: "POST" });
    expect(res.status).toBe(200);
    expect(platform.leaves).toEqual([EVENT.id]);
    expect(existsSync(eventDir())).toBe(false);
    expect(r.state.receiver).toMatchObject({ joinedEvent: null, assignedEvents: 0, platformConfigured: true });
    // still registered: the token is kept for the next join; the joined event is forgotten
    expect(JSON.parse(readFileSync(configFile, "utf8"))).toMatchObject({ deviceToken: "rdev_joined-token", joinedEvent: null });

    // nothing to leave now
    expect((await local("/api/join/leave", { method: "POST" })).status).toBe(409);
  });

  it("staff remove it on the platform: the next sync deletes the files and forgets the event", async () => {
    expect((await joinNow()).status).toBe(200);
    await until(() => existsSync(path.join(eventDir(), "manifest.json")));
    platform.assigned = false; // removed in the workspace
    await r.scheduler.syncAll();
    expect(existsSync(eventDir())).toBe(false);
    expect(r.state.receiver).toMatchObject({ joinedEvent: null, assignedEvents: 0 });
    const saved = () => {
      try {
        return JSON.parse(readFileSync(configFile, "utf8")) as { joinedEvent?: unknown };
      } catch {
        return null; // being written
      }
    };
    await until(() => saved()?.joinedEvent === null);
  });

  it("leaving needs the platform", async () => {
    expect((await joinNow()).status).toBe(200);
    await until(() => existsSync(path.join(eventDir(), "manifest.json")));
    platform.mode = "down";
    const res = await local("/api/join/leave", { method: "POST" });
    expect(res.status).toBe(502);
    expect(existsSync(eventDir())).toBe(true);
    expect(r.state.receiver.joinedEvent).toMatchObject({ id: EVENT.id });
  });
});
