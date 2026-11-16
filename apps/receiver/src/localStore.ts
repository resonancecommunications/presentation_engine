import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  CATEGORY_DIRS,
  eventManifestSchema,
  localRelativePath,
  SYNC_STATUSES,
  type EventManifest,
  type ManifestFile,
} from "@resonance/shared";
import { z } from "zod";

/**
 * Local event storage on the presentation computer:
 *
 *   <dataDir>/Events/<eventId>/
 *     presentations/ videos/ images/ audio/ documents/ web_content/
 *     manifest.json      server manifest + local sync state
 *
 * Paths are derived only from validated manifest fields (uuid, version,
 * category, whitelisted extension), never from a server-supplied path.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Files the receiver manages: <uuid>_v<n>_<slug>[.ext][.partial] */
const MANAGED_FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_v\d+_/i;

export const localFileStateSchema = z.object({
  path: z.string(),
  version: z.number().int(),
  sha256: z.string(),
  sizeBytes: z.number().int(),
  status: z.enum(SYNC_STATUSES),
  verifiedAt: z.string().nullable(),
  /** mtime at verification, lets a later sync skip re-hashing an untouched file. */
  mtimeMs: z.number().nullable(),
  error: z.string().nullable(),
});
export type LocalFileState = z.infer<typeof localFileStateSchema>;

export const localManifestSchema = eventManifestSchema.extend({
  local: z.object({
    syncedAt: z.string(),
    platformUrl: z.string().nullable(),
    files: z.record(z.string(), localFileStateSchema),
  }),
});
export type LocalManifest = z.infer<typeof localManifestSchema>;

export class LocalStore {
  constructor(readonly dataDir: string) {}

  eventDir(eventId: string): string {
    if (!UUID_RE.test(eventId)) throw new Error(`Invalid event id: ${eventId}`);
    return path.join(this.dataDir, "Events", eventId);
  }

  filePath(eventId: string, f: Pick<ManifestFile, "fileId" | "version" | "originalName" | "category">): string {
    return path.join(this.eventDir(eventId), localRelativePath(f));
  }

  /** Extraction folder for a ZIP web package version. */
  packageDir(eventId: string, f: Pick<ManifestFile, "fileId" | "version">): string {
    return path.join(this.eventDir(eventId), CATEGORY_DIRS.web_content, ".packages", `${f.fileId}_v${f.version}`);
  }

  relativePath(f: Pick<ManifestFile, "fileId" | "version" | "originalName" | "category">): string {
    return localRelativePath(f);
  }

  /** The event's transition video between program items: _transition/<sha256>.<ext> (from validated manifest fields). */
  transitionPath(eventId: string, t: { sha256: string; mimeType: string }): string {
    if (!/^[a-f0-9]{64}$/.test(t.sha256)) throw new Error("Invalid transition checksum");
    const ext = t.mimeType === "video/webm" ? "webm" : t.mimeType === "video/quicktime" ? "mov" : "mp4";
    return path.join(this.eventDir(eventId), "_transition", `${t.sha256}.${ext}`);
  }

  async ensureLayout(eventId: string): Promise<void> {
    for (const dir of Object.values(CATEGORY_DIRS)) {
      await mkdir(path.join(this.eventDir(eventId), dir), { recursive: true });
    }
  }

  async readManifest(eventId: string): Promise<LocalManifest | null> {
    try {
      const raw = await readFile(path.join(this.eventDir(eventId), "manifest.json"), "utf8");
      return localManifestSchema.parse(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error(`Local manifest for ${eventId} is unreadable: ${(err as Error).message}`);
    }
  }

  /** Atomic write: a crash mid-write never leaves a truncated manifest. */
  async writeManifest(eventId: string, manifest: LocalManifest): Promise<void> {
    const dir = this.eventDir(eventId);
    await mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `.manifest.${process.pid}.tmp`);
    await writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n");
    await rename(tmp, path.join(dir, "manifest.json"));
  }

  // ---------------------------------------------------------------- purged events

  private purgedFile(): string {
    return path.join(this.dataDir, "purged.json");
  }

  /**
   * Events whose local copy the operator deleted after the platform marked them
   * completed. Sync skips them while they stay completed / archived; if an
   * event is reopened on the platform it is downloaded again.
   */
  async readPurged(): Promise<Record<string, { purgedAt: string; title: string }>> {
    try {
      return JSON.parse(await readFile(this.purgedFile(), "utf8")) as Record<string, { purgedAt: string; title: string }>;
    } catch {
      return {};
    }
  }

  async isPurged(eventId: string): Promise<boolean> {
    return eventId in (await this.readPurged());
  }

  private async writePurged(data: Record<string, { purgedAt: string; title: string }>): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.purgedFile()}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n");
    await rename(tmp, this.purgedFile());
  }

  async unmarkPurged(eventId: string): Promise<void> {
    const data = await this.readPurged();
    if (!(eventId in data)) return;
    delete data[eventId];
    await this.writePurged(data);
  }

  /** Deletes the event's folder (manifest, files, extracted packages) and remembers it as purged. */
  async purgeEvent(eventId: string, title: string): Promise<void> {
    const data = await this.readPurged();
    data[eventId] = { purgedAt: new Date().toISOString(), title };
    await this.writePurged(data); // first: an interrupted delete is not re-downloaded
    await rm(this.eventDir(eventId), { recursive: true, force: true });
  }

  /** Deletes one event's folder (the computer left it or was removed from it). Not remembered as purged. */
  async removeEvent(eventId: string): Promise<void> {
    await rm(this.eventDir(eventId), { recursive: true, force: true });
    await this.unmarkPurged(eventId);
  }

  /** Deletes every event stored on this computer (it was revoked). Nothing is remembered as purged. */
  async removeAllEvents(): Promise<void> {
    await rm(path.join(this.dataDir, "Events"), { recursive: true, force: true });
    await rm(this.purgedFile(), { force: true });
  }

  async listEvents(): Promise<LocalManifest[]> {
    let entries: string[];
    try {
      entries = await readdir(path.join(this.dataDir, "Events"));
    } catch {
      return [];
    }
    const out: LocalManifest[] = [];
    for (const id of entries.filter((e) => UUID_RE.test(e))) {
      const m = await this.readManifest(id).catch(() => null);
      if (m) out.push(m);
    }
    return out.sort((a, b) => a.event.startsAt.localeCompare(b.event.startsAt));
  }

  /**
   * Deletes receiver-managed files that the manifest no longer references
   * (old versions, deleted files). Files an operator placed manually are kept.
   */
  async removeObsolete(eventId: string, manifest: EventManifest): Promise<string[]> {
    const keep = new Set(manifest.files.map((f) => localRelativePath(f)));
    const removed: string[] = [];
    for (const dir of Object.values(CATEGORY_DIRS)) {
      let names: string[];
      try {
        names = await readdir(path.join(this.eventDir(eventId), dir));
      } catch {
        continue;
      }
      for (const name of names) {
        const rel = `${dir}/${name}`;
        const isPartialOfKept = name.endsWith(".partial") && keep.has(rel.slice(0, -".partial".length));
        if (MANAGED_FILE_RE.test(name) && !keep.has(rel) && !isPartialOfKept) {
          try {
            await rm(path.join(this.eventDir(eventId), rel), { force: true });
            removed.push(rel);
          } catch {
            // e.g. Windows refuses to delete a file the viewer has open; retried next sync.
          }
        }
      }
    }
    // Transition videos other than the current one (replaced or turned off).
    const tDir = path.join(this.eventDir(eventId), "_transition");
    const keepT = manifest.transition ? path.basename(this.transitionPath(eventId, manifest.transition)) : null;
    for (const name of await readdir(tDir).catch(() => [] as string[])) {
      if (name !== keepT && name !== `${keepT}.partial`) {
        await rm(path.join(tDir, name), { force: true }).catch(() => {});
        removed.push(`_transition/${name}`);
      }
    }
    // Extracted packages of versions that are no longer current.
    const pkgRoot = path.join(this.eventDir(eventId), CATEGORY_DIRS.web_content, ".packages");
    const keepPkgs = new Set(manifest.files.map((f) => `${f.fileId}_v${f.version}`));
    for (const name of await readdir(pkgRoot).catch(() => [] as string[])) {
      if (!keepPkgs.has(name)) {
        await rm(path.join(pkgRoot, name), { recursive: true, force: true }).catch(() => {});
        removed.push(`${CATEGORY_DIRS.web_content}/.packages/${name}`);
      }
    }
    return removed;
  }
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

export async function statOrNull(file: string) {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}
