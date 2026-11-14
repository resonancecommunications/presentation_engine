import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import type { FileCategory, ServerMessage } from "@resonance/shared";
import { LocalStore, type LocalManifest } from "../src/localStore.ts";

export interface FixtureFile {
  fileId?: string;
  name: string;
  category: FileCategory;
  mimeType: string;
  content: Buffer;
  status?: "synced" | "missing" | "corrupted";
}

/** Writes an already-synced event straight into local storage (as `sync` would leave it). */
export async function writeLocalEvent(
  store: LocalStore,
  files: FixtureFile[],
  items: { title: string; fileIndexes: number[] }[] = [],
  eventId = randomUUID(),
) {
  const withIds = files.map((f) => ({ ...f, fileId: f.fileId ?? randomUUID() }));
  const manifestFiles = withIds.map((f) => ({
    fileId: f.fileId,
    displayName: f.name,
    category: f.category,
    version: 1,
    originalName: f.name,
    mimeType: f.mimeType,
    sizeBytes: f.content.length,
    sha256: createHash("sha256").update(f.content).digest("hex"),
    required: true,
    downloadUrl: `/api/files/${f.fileId}/content?version=1`,
  }));
  const manifestItems = items.map((it, i) => ({
    id: randomUUID(),
    title: it.title,
    plannedStart: new Date(Date.UTC(2026, 11, 1, 9 + i)).toISOString(),
    durationMinutes: 30,
    displayOrder: i,
    status: "pending",
    fileIds: it.fileIndexes.map((x) => withIds[x]!.fileId),
  }));
  await store.ensureLayout(eventId);
  const local: LocalManifest["local"]["files"] = {};
  for (const f of manifestFiles) {
    const fx = withIds.find((w) => w.fileId === f.fileId)!;
    const p = store.filePath(eventId, f);
    if (fx.status !== "missing") {
      await mkdir(path.dirname(p), { recursive: true });
      await writeFile(p, fx.content);
    }
    local[f.fileId] = {
      path: store.relativePath(f),
      version: 1,
      sha256: f.sha256,
      sizeBytes: f.sizeBytes,
      status: fx.status ?? "synced",
      verifiedAt: new Date().toISOString(),
      mtimeMs: null,
      error: null,
    };
  }
  const manifest: LocalManifest = {
    manifestVersion: 1,
    revision: "fixture",
    generatedAt: new Date().toISOString(),
    event: { id: eventId, title: "Fixture Event", venue: null, startsAt: "2026-12-01T09:00:00.000Z", endsAt: "2026-12-01T17:00:00.000Z", status: "ready" },
    items: manifestItems,
    files: manifestFiles,
    local: { syncedAt: new Date().toISOString(), platformUrl: null, files: local },
  };
  await store.writeManifest(eventId, manifest);
  return { eventId, fileIds: withIds.map((f) => f.fileId), itemIds: manifestItems.map((i) => i.id) };
}

/** WebSocket test client with "wait for the next message of type X". */
export class Client {
  private queue: ServerMessage[] = [];
  private waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  closeCode: number | null = null;
  readonly closed: Promise<number>;

  constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as ServerMessage;
      const i = this.waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(msg);
      else this.queue.push(msg);
    });
    this.closed = new Promise((r) => ws.on("close", (code) => r((this.closeCode = code))));
  }

  static async open(url: string, hello: unknown, headers: Record<string, string> = {}): Promise<Client> {
    const ws = new WebSocket(url, { headers });
    const c = new Client(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify(hello));
    return c;
  }

  next<T extends ServerMessage["type"]>(type: T, pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true, timeoutMs = 3000) {
    const match = (m: ServerMessage) => m.type === type && pred(m as Extract<ServerMessage, { type: T }>);
    const i = this.queue.findIndex(match);
    if (i >= 0) return Promise.resolve(this.queue.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>);
    return new Promise<Extract<ServerMessage, { type: T }>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeoutMs);
      this.waiters.push({ pred: match, resolve: (m) => (clearTimeout(t), resolve(m as Extract<ServerMessage, { type: T }>)) });
    });
  }

  send(msg: unknown) {
    this.ws.send(JSON.stringify(msg));
  }

  close() {
    this.ws.close();
  }
}
