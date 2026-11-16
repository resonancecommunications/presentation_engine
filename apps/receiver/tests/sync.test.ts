import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EventManifest, FileCategory, SyncReport } from "@resonance/shared";
import { LocalStore } from "../src/localStore.ts";
import { PlatformClient } from "../src/platformClient.ts";
import { syncEvent, verifyEvent } from "../src/sync.ts";
import { Scheduler } from "../src/service/scheduler.ts";
import { initialTimer, type ReceiverState } from "@resonance/shared";

/**
 * A minimal stand-in for the platform's receiver-facing API (manifest,
 * content with Range, sync report), so the receiver is tested on its own.
 * The real platform implements the same contract (covered by platform tests
 * and the end-to-end smoke script).
 */
const TOKEN = "rdev_test-token";
const EVENT_ID = randomUUID();
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

interface FakeFile {
  fileId: string;
  version: number;
  name: string;
  category: FileCategory;
  content: Buffer;
  /** Serve different bytes than the manifest claims (simulates corruption). */
  serve?: Buffer;
  required?: boolean;
}

class FakePlatform {
  files: FakeFile[] = [];
  reports: SyncReport[] = [];
  rangeRequests: string[] = [];
  downloads = 0;
  /** Cut the response after N bytes (simulates a dropped connection). */
  cutAfter: number | null = null;
  /** Event status on the platform. */
  status = "ready";
  /** The event's transition video between items (null = none). */
  transition: { id: string; content: Buffer; serve?: Buffer } | null = null;
  server!: http.Server;
  url = "";

  async start() {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    this.server.closeAllConnections();
    return new Promise<void>((r) => this.server.close(() => r()));
  }

  manifest(): EventManifest {
    return {
      manifestVersion: 1,
      revision: sha(Buffer.from(JSON.stringify(this.files.map((f) => [f.fileId, f.version])))).slice(0, 32),
      generatedAt: new Date().toISOString(),
      event: { id: EVENT_ID, title: "Test Event", venue: null, startsAt: "2026-12-01T09:00:00.000Z", endsAt: "2026-12-01T17:00:00.000Z", status: this.status },
      items: [],
      files: this.files.map((f) => ({
        fileId: f.fileId,
        displayName: f.name,
        category: f.category,
        version: f.version,
        originalName: f.name,
        mimeType: "application/octet-stream",
        sizeBytes: f.content.length,
        sha256: sha(f.content),
        required: f.required ?? true,
        downloadUrl: `/api/files/${f.fileId}/content?version=${f.version}`,
      })),
      transition: this.transition && {
        id: this.transition.id,
        mimeType: "video/mp4",
        sizeBytes: this.transition.content.length,
        sha256: sha(this.transition.content),
        downloadUrl: `/api/transitions/${this.transition.id}/content`,
      },
    };
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "Unknown or revoked device token" } }));
      return;
    }
    const url = new URL(req.url!, this.url);
    if (url.pathname === `/api/events/${EVENT_ID}/manifest`) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(this.manifest()));
      return;
    }
    if (url.pathname === `/api/devices/me/events/${EVENT_ID}`) {
      const e = this.manifest().event;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ event: { id: e.id, title: e.title, startsAt: e.startsAt, endsAt: e.endsAt, status: e.status } }));
      return;
    }
    if (this.transition && url.pathname === `/api/transitions/${this.transition.id}/content`) {
      this.downloads++;
      return void res.writeHead(200).end(this.transition.serve ?? this.transition.content);
    }
    const m = /^\/api\/files\/([^/]+)\/content$/.exec(url.pathname);
    if (m) {
      const f = this.files.find((x) => x.fileId === m[1]);
      if (!f) return void res.writeHead(404).end();
      this.downloads++;
      const body = f.serve ?? f.content;
      const range = req.headers.range;
      if (range) {
        this.rangeRequests.push(range);
        const start = Number(/bytes=(\d+)-/.exec(range)![1]);
        if (start >= body.length) return void res.writeHead(416).end();
        res.writeHead(206, { "content-range": `bytes ${start}-${body.length - 1}/${body.length}`, "content-length": body.length - start });
        res.end(body.subarray(start));
        return;
      }
      if (this.cutAfter !== null) {
        res.writeHead(200, { "content-length": body.length });
        res.write(body.subarray(0, this.cutAfter));
        this.cutAfter = null;
        setTimeout(() => res.destroy(), 20);
        return;
      }
      res.writeHead(200, { "content-length": body.length }).end(body);
      return;
    }
    if (url.pathname === "/api/devices/sync-report" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        this.reports.push(JSON.parse(raw));
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      });
      return;
    }
    res.writeHead(404).end();
  }
}

let platform: FakePlatform;
let store: LocalStore;
let client: PlatformClient;
let dataDir: string;

const file = (name: string, category: FileCategory, content: Buffer | string, extra: Partial<FakeFile> = {}): FakeFile => ({
  fileId: randomUUID(),
  version: 1,
  name,
  category,
  content: Buffer.isBuffer(content) ? content : Buffer.from(content),
  ...extra,
});

beforeEach(async () => {
  platform = new FakePlatform();
  await platform.start();
  dataDir = mkdtempSync(path.join(tmpdir(), "resonance-receiver-"));
  store = new LocalStore(dataDir);
  client = new PlatformClient(platform.url, TOKEN);
});

afterEach(async () => {
  await platform.stop();
});

const eventDir = () => path.join(dataDir, "Events", EVENT_ID);

describe("syncEvent", () => {
  it("downloads every file into the category layout, verifies it and writes manifest.json", async () => {
    const deck = file("Keynote.pptx", "presentation", "PK-deck-bytes");
    const video = file("Intro.mp4", "video", Buffer.alloc(300_000, 7));
    platform.files = [deck, video];

    const r = await syncEvent(client, store, EVENT_ID);
    expect(r).toMatchObject({ total: 2, synced: 2, downloaded: 2, failed: 0, reported: true });

    expect((await readdir(eventDir())).sort()).toEqual(
      ["audio", "documents", "images", "manifest.json", "presentations", "videos", "web_content"].sort(),
    );
    const videoPath = path.join(eventDir(), "videos", `${video.fileId}_v1_Intro.mp4`);
    expect(sha(await readFile(videoPath))).toBe(sha(video.content));

    const local = JSON.parse(await readFile(path.join(eventDir(), "manifest.json"), "utf8"));
    expect(local.event.title).toBe("Test Event");
    expect(local.local.files[deck.fileId]).toMatchObject({ status: "synced", path: `presentations/${deck.fileId}_v1_Keynote.pptx` });

    expect(platform.reports).toHaveLength(1);
    expect(platform.reports[0]!.files.map((f) => f.status)).toEqual(["synced", "synced"]);
  });

  it("does not re-download files that are already verified", async () => {
    platform.files = [file("a.pdf", "document", "%PDF-a"), file("b.png", "image", "png-bytes")];
    await syncEvent(client, store, EVENT_ID);
    const before = platform.downloads;
    const r = await syncEvent(client, store, EVENT_ID);
    expect(platform.downloads).toBe(before);
    expect(r.downloaded).toBe(0);
    expect(r.synced).toBe(2);
  });

  it("downloads the transition video, verifies it, and replaces it when it changes", async () => {
    platform.files = [file("deck.pptx", "presentation", "slides")];
    const first = Buffer.from("transition-one");
    platform.transition = { id: randomUUID(), content: first };
    await syncEvent(client, store, EVENT_ID);
    const t1 = path.join(eventDir(), "_transition", `${sha(first)}.mp4`);
    expect(await readFile(t1, "utf8")).toBe("transition-one");

    // unchanged: not downloaded again
    const before = platform.downloads;
    await syncEvent(client, store, EVENT_ID);
    expect(platform.downloads).toBe(before);

    // replaced: the new one downloads, the old one is removed
    const second = Buffer.from("transition-two");
    platform.transition = { id: randomUUID(), content: second };
    const r = await syncEvent(client, store, EVENT_ID);
    expect(await readdir(path.join(eventDir(), "_transition"))).toEqual([`${sha(second)}.mp4`]);
    expect(r.removed).toEqual([`_transition/${sha(first)}.mp4`]);

    // corrupted bytes never land; the event is still ready (the transition is optional)
    const bad = Buffer.from("transition-three");
    platform.transition = { id: randomUUID(), content: bad, serve: Buffer.from("something-else!!") };
    const events: string[] = [];
    await syncEvent(client, store, EVENT_ID, { onEvent: (e) => e.type === "transition" && events.push(e.error ?? "") });
    expect(events[0]).toMatch(/checksum mismatch/);
    expect(await readdir(path.join(eventDir(), "_transition"))).toEqual([]);
    expect((await verifyEvent(store, EVENT_ID)).ready).toBe(true);

    // turned off: removed
    platform.transition = null;
    await syncEvent(client, store, EVENT_ID);
    expect(await readdir(path.join(eventDir(), "_transition"))).toEqual([]);
  });

  it("fetches a new version and removes the outdated one", async () => {
    const f = file("deck.pptx", "presentation", "version-one");
    platform.files = [f];
    await syncEvent(client, store, EVENT_ID);

    platform.files = [{ ...f, version: 2, content: Buffer.from("version-two") }];
    const r = await syncEvent(client, store, EVENT_ID);
    expect(r.downloaded).toBe(1);
    expect(r.removed).toEqual([`presentations/${f.fileId}_v1_deck.pptx`]);
    const files = await readdir(path.join(eventDir(), "presentations"));
    expect(files).toEqual([`${f.fileId}_v2_deck.pptx`]);
  });

  it("resumes an interrupted download with an HTTP range request", async () => {
    const big = file("long.mp4", "video", Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251)));
    platform.files = [big];
    platform.cutAfter = 50_000;
    // First attempt is cut off; second attempt resumes from the partial file.
    const r = await syncEvent(client, store, EVENT_ID);
    expect(r.synced).toBe(1);
    expect(platform.rangeRequests.length).toBe(1);
    expect(Number(/bytes=(\d+)-/.exec(platform.rangeRequests[0]!)![1])).toBeGreaterThan(0);
    const p = path.join(eventDir(), "videos", `${big.fileId}_v1_long.mp4`);
    expect(sha(await readFile(p))).toBe(sha(big.content));
  });

  it("marks a file corrupted when the downloaded bytes never match the checksum", async () => {
    const bad = file("bad.pdf", "document", "expected-content", { serve: Buffer.from("tampered-content") });
    platform.files = [bad, file("ok.pdf", "document", "fine")];
    const r = await syncEvent(client, store, EVENT_ID);
    expect(r.failed).toBe(1);
    expect(r.files[bad.fileId]).toMatchObject({ status: "corrupted" });
    // nothing unverified is left at the final path
    const docs = await readdir(path.join(eventDir(), "documents"));
    expect(docs.some((n) => n.startsWith(bad.fileId))).toBe(false);
    expect(platform.reports[0]!.files.find((f) => f.fileId === bad.fileId)!.status).toBe("corrupted");
  });

  it("replaces a locally modified file", async () => {
    const f = file("a.pdf", "document", "original");
    platform.files = [f];
    await syncEvent(client, store, EVENT_ID);
    const p = path.join(eventDir(), "documents", `${f.fileId}_v1_a.pdf`);
    await writeFile(p, "modified");
    const r = await syncEvent(client, store, EVENT_ID);
    expect(r.downloaded).toBe(1);
    expect((await readFile(p, "utf8"))).toBe("original");
  });

  it("keeps files the operator placed manually", async () => {
    platform.files = [file("a.png", "image", "img")];
    await syncEvent(client, store, EVENT_ID);
    await writeFile(path.join(eventDir(), "images", "backup-logo.png"), "mine");
    platform.files = [];
    const r = await syncEvent(client, store, EVENT_ID);
    expect(r.removed).toHaveLength(1);
    expect(await readdir(path.join(eventDir(), "images"))).toEqual(["backup-logo.png"]);
  });

  it("leaves the local copy untouched when the platform is unreachable", async () => {
    platform.files = [file("a.pdf", "document", "abc")];
    await syncEvent(client, store, EVENT_ID);
    const before = await readFile(path.join(eventDir(), "manifest.json"), "utf8");
    await platform.stop();
    await expect(syncEvent(client, store, EVENT_ID)).rejects.toThrow();
    expect(await readFile(path.join(eventDir(), "manifest.json"), "utf8")).toBe(before);
    await platform.start(); // for afterEach
  });

  it("fails clearly with a bad device token", async () => {
    const bad = new PlatformClient(platform.url, "rdev_wrong");
    await expect(syncEvent(bad, store, EVENT_ID)).rejects.toThrow(/revoked device token/);
  });
});

describe("verifyEvent (offline)", () => {
  it("detects missing and corrupted files without network access", async () => {
    const a = file("a.pdf", "document", "aaa");
    const b = file("b.mp4", "video", "bbb");
    const c = file("c.png", "image", "ccc", { required: false });
    platform.files = [a, b, c];
    await syncEvent(client, store, EVENT_ID);
    await platform.stop();

    let v = await verifyEvent(store, EVENT_ID);
    expect(v.ready).toBe(true);

    await writeFile(path.join(eventDir(), "videos", `${b.fileId}_v1_b.mp4`), "XXX");
    const { rm } = await import("node:fs/promises");
    await rm(path.join(eventDir(), "images", `${c.fileId}_v1_c.png`));
    v = await verifyEvent(store, EVENT_ID);
    expect(Object.fromEntries(v.files.map((f) => [f.displayName, f.status]))).toEqual({
      "a.pdf": "synced",
      "b.mp4": "corrupted",
      "c.png": "missing",
    });
    expect(v.ready).toBe(false);
    // statuses persisted locally for later reporting
    const local = JSON.parse(await readFile(path.join(eventDir(), "manifest.json"), "utf8"));
    expect(local.local.files[b.fileId].status).toBe("corrupted");
    await platform.start();
  });

  it("reports ready when only unassigned files are missing", async () => {
    const opt = file("extra.png", "image", "x", { required: false });
    platform.files = [file("a.pdf", "document", "a"), opt];
    await syncEvent(client, store, EVENT_ID);
    const { rm } = await import("node:fs/promises");
    await rm(path.join(eventDir(), "images", `${opt.fileId}_v1_extra.png`));
    expect((await verifyEvent(store, EVENT_ID)).ready).toBe(true);
  });

  it("rejects unknown events and invalid ids", async () => {
    await expect(verifyEvent(store, randomUUID())).rejects.toThrow(/not been synced/);
    await expect(verifyEvent(store, "../../etc")).rejects.toThrow(/Invalid event id/);
  });
});

it("ignores stray directories when listing local events", async () => {
  platform.files = [file("a.pdf", "document", "a")];
  await syncEvent(client, store, EVENT_ID);
  await mkdir(path.join(dataDir, "Events", "not-an-event"), { recursive: true });
  const events = await store.listEvents();
  expect(events.map((e) => e.event.id)).toEqual([EVENT_ID]);
});

describe("removing a completed event from this computer", () => {
  const newState = (): ReceiverState => ({
    receiver: { version: "test", deviceName: null, platformConfigured: true, platformOnline: true, lastSyncAt: null, syncing: false, syncError: null },
    display: { connected: false, screens: null, needsInteraction: false },
    current: null,
    holding: { active: false, message: null },
    screens: [],
    timer: initialTimer(),
    events: [],
    controllers: 0,
  });
  const scheduler = (state = newState(), c: PlatformClient | null = client) =>
    new Scheduler(state, store, c, () => {}, { syncIntervalMs: 60_000, heartbeatMs: 60_000, controlUrls: () => [] });
  const exists = (p: string) => readdir(p).then(() => true, () => false);

  it("is refused until the platform marks the event completed", async () => {
    platform.files = [file("deck.pdf", "document", "deck")];
    await syncEvent(client, store, EVENT_ID);
    platform.status = "live";
    await expect(scheduler().purgeEvent(EVENT_ID)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/marked Completed/) });
    expect(await exists(eventDir())).toBe(true);
  });

  it("is refused while the platform cannot confirm it (offline or no platform)", async () => {
    platform.files = [file("deck.pdf", "document", "deck")];
    await syncEvent(client, store, EVENT_ID);
    platform.status = "completed";
    await expect(scheduler(newState(), new PlatformClient("http://127.0.0.1:9", TOKEN)).purgeEvent(EVENT_ID)).rejects.toMatchObject({ status: 503 });
    await expect(scheduler(newState(), null).purgeEvent(EVENT_ID)).rejects.toMatchObject({ status: 409 });
    expect(await exists(eventDir())).toBe(true);
  });

  it("is refused while one of its files is on screen", async () => {
    const f = file("deck.pdf", "document", "deck");
    platform.files = [f];
    await syncEvent(client, store, EVENT_ID);
    platform.status = "completed";
    const state = newState();
    state.current = { eventId: EVENT_ID, fileId: f.fileId, itemId: null, name: "deck.pdf", category: "document", page: 1, pageCount: 1, playback: "idle", position: null, duration: null, volume: null, zoom: "fit", error: null };
    await expect(scheduler(state).purgeEvent(EVENT_ID)).rejects.toMatchObject({ message: expect.stringMatching(/on screen/) });
  });

  it("deletes the files, tells the platform, and is not downloaded again unless the event is reopened", async () => {
    const f = file("deck.pdf", "document", "deck");
    platform.files = [f];
    await syncEvent(client, store, EVENT_ID);
    platform.status = "completed";
    const state = newState();
    await scheduler(state).purgeEvent(EVENT_ID);

    expect(await exists(eventDir())).toBe(false);
    expect(state.events).toEqual([]);
    expect(platform.reports.at(-1)?.files).toEqual([{ fileId: f.fileId, version: 1, status: "missing" }]);

    const downloads = platform.downloads;
    const r = await syncEvent(client, store, EVENT_ID); // still completed: stays deleted
    expect(r.total).toBe(0);
    expect(await exists(eventDir())).toBe(false);
    expect(platform.downloads).toBe(downloads);

    platform.status = "live"; // reopened on the platform
    await syncEvent(client, store, EVENT_ID);
    expect(platform.downloads).toBe(downloads + 1);
    expect((await store.readManifest(EVENT_ID))?.local.files[f.fileId]?.status).toBe("synced");
    expect(await store.isPurged(EVENT_ID)).toBe(false);
  });
});
