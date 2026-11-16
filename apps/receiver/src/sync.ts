import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { PURGEABLE_EVENT_STATUSES, type EventManifest, type ManifestFile, type ManifestTransition, type SyncStatus } from "@resonance/shared";
import { LocalStore, sha256File, statOrNull, type LocalFileState, type LocalManifest } from "./localStore.ts";
import type { PlatformClient } from "./platformClient.ts";

/**
 * Pre-event synchronisation: make the local copy of an event match the
 * platform's manifest, verifying every file by SHA-256.
 *
 * Guarantees:
 *  - A file only appears at its final path after its checksum verified.
 *  - Interrupted downloads resume from the .partial file (HTTP Range).
 *  - If the platform is unreachable, the existing local copy is untouched.
 *  - The local manifest.json is rewritten atomically at the end.
 */

export type SyncEventType =
  | { type: "manifest"; revision: string; files: number; totalBytes: number }
  | { type: "file-start"; file: ManifestFile; resumeFrom: number }
  | { type: "file-progress"; file: ManifestFile; bytes: number }
  | { type: "file-done"; file: ManifestFile; status: SyncStatus; action: "verified" | "downloaded" | "failed"; error?: string }
  | { type: "cleanup"; removed: string[] }
  | { type: "report"; ok: boolean; error?: string }
  | { type: "transition"; ok: boolean; error?: string };

export interface SyncResult {
  eventId: string;
  revision: string;
  total: number;
  synced: number;
  downloaded: number;
  failed: number;
  bytesDownloaded: number;
  removed: string[];
  reported: boolean;
  files: Record<string, LocalFileState>;
}

export interface SyncOptions {
  onEvent?: (e: SyncEventType) => void;
  /** Download attempts per file before giving up (checksum mismatch / network). */
  attempts?: number;
}

export async function syncEvent(
  client: PlatformClient,
  store: LocalStore,
  eventId: string,
  opts: SyncOptions = {},
): Promise<SyncResult> {
  const emit = opts.onEvent ?? (() => {});
  const attempts = opts.attempts ?? 2;

  // Fetch first: if we are offline this throws and nothing local changes.
  const manifest = await client.getManifest(eventId);

  // Deleted from this computer after the event was completed: stay deleted
  // while it remains completed; download again if it was reopened.
  if (await store.isPurged(eventId)) {
    if (PURGEABLE_EVENT_STATUSES.includes(manifest.event.status)) {
      return { eventId, revision: manifest.revision, total: 0, synced: 0, downloaded: 0, failed: 0, bytesDownloaded: 0, removed: [], reported: false, files: {} };
    }
    await store.unmarkPurged(eventId);
  }
  emit({
    type: "manifest",
    revision: manifest.revision,
    files: manifest.files.length,
    totalBytes: manifest.files.reduce((n, f) => n + f.sizeBytes, 0),
  });

  await store.ensureLayout(eventId);
  const previous = await store.readManifest(eventId);
  const files: Record<string, LocalFileState> = {};
  let downloaded = 0;
  let bytesDownloaded = 0;

  for (const f of manifest.files) {
    const finalPath = store.filePath(eventId, f);
    const rel = store.relativePath(f);
    const base = { path: rel, version: f.version, sha256: f.sha256, sizeBytes: f.sizeBytes };

    // 1. Already present and verified?
    const existing = await statOrNull(finalPath);
    if (existing && existing.size === f.sizeBytes) {
      const prev = previous?.local.files[f.fileId];
      const unchangedSinceVerify =
        prev?.status === "synced" && prev.sha256 === f.sha256 && prev.path === rel && prev.mtimeMs === existing.mtimeMs;
      if (unchangedSinceVerify || (await sha256File(finalPath)) === f.sha256) {
        files[f.fileId] = { ...base, status: "synced", verifiedAt: prev?.verifiedAt ?? new Date().toISOString(), mtimeMs: existing.mtimeMs, error: null };
        emit({ type: "file-done", file: f, status: "synced", action: "verified" });
        continue;
      }
    }
    // A wrong file at the final path is moved out of the way (redownloaded below).
    if (existing) await rm(finalPath, { force: true });

    // 2. Download (resuming a partial if present), verify, then move into place.
    const partial = `${finalPath}.partial`;
    let lastError = "unknown error";
    let ok = false;
    for (let attempt = 1; attempt <= attempts && !ok; attempt++) {
      try {
        const partialStat = await statOrNull(partial);
        let resumeFrom = partialStat && partialStat.size < f.sizeBytes ? partialStat.size : 0;
        if (partialStat && partialStat.size >= f.sizeBytes) {
          // Complete (or oversized) partial: verify it rather than refetching.
          if (partialStat.size === f.sizeBytes && (await sha256File(partial)) === f.sha256) {
            ok = true;
            break;
          }
          await rm(partial, { force: true });
          resumeFrom = 0;
        }
        emit({ type: "file-start", file: f, resumeFrom });
        const { written } = await client.download(f.downloadUrl, partial, resumeFrom, (n) =>
          emit({ type: "file-progress", file: f, bytes: n }),
        );
        bytesDownloaded += written;
        const st = await statOrNull(partial);
        if (st?.size === f.sizeBytes && (await sha256File(partial)) === f.sha256) {
          ok = true;
        } else {
          lastError = `checksum mismatch (got ${st?.size ?? 0} of ${f.sizeBytes} bytes)`;
          await rm(partial, { force: true });
        }
      } catch (err) {
        lastError = (err as Error).message;
        // Keep the partial: the next attempt or next sync resumes from it.
      }
    }

    if (ok) {
      await rename(partial, finalPath);
      const st = await statOrNull(finalPath);
      downloaded++;
      files[f.fileId] = { ...base, status: "synced", verifiedAt: new Date().toISOString(), mtimeMs: st?.mtimeMs ?? null, error: null };
      emit({ type: "file-done", file: f, status: "synced", action: "downloaded" });
    } else {
      const status: SyncStatus = lastError.startsWith("checksum mismatch") ? "corrupted" : "failed";
      files[f.fileId] = { ...base, status, verifiedAt: null, mtimeMs: null, error: lastError };
      emit({ type: "file-done", file: f, status, action: "failed", error: lastError });
    }
  }

  const transitionError = manifest.transition ? await syncTransition(client, store, eventId, manifest.transition, attempts) : null;
  if (transitionError) emit({ type: "transition", ok: false, error: transitionError });

  const removed = await store.removeObsolete(eventId, manifest);
  if (removed.length) emit({ type: "cleanup", removed });

  const local: LocalManifest = {
    ...manifest,
    local: { syncedAt: new Date().toISOString(), platformUrl: null, files },
  };
  await store.writeManifest(eventId, local);

  const reported = await report(client, manifest, files, emit);
  const states = Object.values(files);
  return {
    eventId,
    revision: manifest.revision,
    total: manifest.files.length,
    synced: states.filter((s) => s.status === "synced").length,
    downloaded,
    failed: states.filter((s) => s.status !== "synced").length,
    bytesDownloaded,
    removed,
    reported,
    files,
  };
}

/**
 * The transition video between program items: downloaded (resuming), checked
 * against its SHA-256 and kept beside the event's files. Not required for
 * readiness: a missing transition only means no transition is played.
 */
async function syncTransition(client: PlatformClient, store: LocalStore, eventId: string, t: ManifestTransition, attempts: number): Promise<string | null> {
  const finalPath = store.transitionPath(eventId, t);
  await mkdir(path.dirname(finalPath), { recursive: true });
  const existing = await statOrNull(finalPath);
  if (existing?.size === t.sizeBytes) return null; // named by its checksum, verified when downloaded
  if (existing) await rm(finalPath, { force: true });
  const partial = `${finalPath}.partial`;
  let lastError = "unknown error";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const st = await statOrNull(partial);
      const resumeFrom = st && st.size < t.sizeBytes ? st.size : 0;
      if (st && st.size >= t.sizeBytes) await rm(partial, { force: true });
      await client.download(t.downloadUrl, partial, resumeFrom);
      const done = await statOrNull(partial);
      if (done?.size === t.sizeBytes && (await sha256File(partial)) === t.sha256) {
        await rename(partial, finalPath);
        return null;
      }
      lastError = "checksum mismatch";
      await rm(partial, { force: true });
    } catch (err) {
      lastError = (err as Error).message;
    }
  }
  return `Transition video: ${lastError}`;
}

async function report(
  client: PlatformClient,
  manifest: EventManifest,
  files: Record<string, LocalFileState>,
  emit: (e: SyncEventType) => void,
): Promise<boolean> {
  try {
    await client.reportSync({
      eventId: manifest.event.id,
      revision: manifest.revision,
      files: Object.entries(files).map(([fileId, s]) => ({ fileId, version: s.version, status: s.status, error: s.error })),
    });
    emit({ type: "report", ok: true });
    return true;
  } catch (err) {
    emit({ type: "report", ok: false, error: (err as Error).message });
    return false;
  }
}

export interface VerifyFileResult {
  fileId: string;
  displayName: string;
  required: boolean;
  path: string;
  status: SyncStatus;
  error: string | null;
}

export interface VerifyResult {
  eventId: string;
  title: string;
  revision: string;
  syncedAt: string;
  files: VerifyFileResult[];
  /** True when every required file is present and matches its checksum. */
  ready: boolean;
}

/**
 * Offline verification of the local copy: re-hashes every file against the
 * manifest. Needs no network. Updates local statuses in manifest.json.
 */
export async function verifyEvent(store: LocalStore, eventId: string): Promise<VerifyResult> {
  const manifest = await store.readManifest(eventId);
  if (!manifest) throw new Error(`Event ${eventId} has not been synced to this computer`);
  const results: VerifyFileResult[] = [];
  for (const f of manifest.files) {
    const p = store.filePath(eventId, f);
    const rel = store.relativePath(f);
    const st = await statOrNull(p);
    let status: SyncStatus = "synced";
    let error: string | null = null;
    if (!st) {
      status = "missing";
      error = "file not found";
    } else if (st.size !== f.sizeBytes || (await sha256File(p)) !== f.sha256) {
      status = "corrupted";
      error = "checksum mismatch";
    }
    results.push({ fileId: f.fileId, displayName: f.displayName, required: f.required, path: rel, status, error });
    manifest.local.files[f.fileId] = {
      path: rel,
      version: f.version,
      sha256: f.sha256,
      sizeBytes: f.sizeBytes,
      status,
      verifiedAt: status === "synced" ? new Date().toISOString() : null,
      mtimeMs: st?.mtimeMs ?? null,
      error,
    };
  }
  await store.writeManifest(eventId, manifest);
  return {
    eventId,
    title: manifest.event.title,
    revision: manifest.revision,
    syncedAt: manifest.local.syncedAt,
    files: results,
    ready: results.every((r) => !r.required || r.status === "synced"),
  };
}

/** Sends the result of an offline verification once connectivity is back. */
export async function reportVerification(client: PlatformClient, store: LocalStore, eventId: string): Promise<void> {
  const manifest = await store.readManifest(eventId);
  if (!manifest) throw new Error(`Event ${eventId} has not been synced to this computer`);
  await client.reportSync({
    eventId,
    revision: manifest.revision,
    files: Object.entries(manifest.local.files).map(([fileId, s]) => ({ fileId, version: s.version, status: s.status, error: s.error })),
  });
}
