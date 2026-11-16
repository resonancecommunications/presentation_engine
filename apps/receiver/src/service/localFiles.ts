import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { LINK_MIME, parseLinkFile, type ResolvedFile } from "@resonance/shared";
import { LocalStore, statOrNull, type LocalManifest } from "../localStore.ts";
import { ensureExtracted } from "./webPackages.ts";

/**
 * Resolves files for the display from the local event copy. Only files whose
 * last sync/verification succeeded are ever handed to the viewer.
 */
export async function resolveLocalFile(
  store: LocalStore,
  eventId: string,
  fileId: string,
  itemId: string | null,
): Promise<{ file: ResolvedFile; manifest: LocalManifest; path: string }> {
  const manifest = await store.readManifest(eventId).catch(() => null);
  if (!manifest) throw new Error("This event is not stored on the presentation computer");
  const f = manifest.files.find((x) => x.fileId === fileId);
  if (!f) throw new Error("File is not part of this event on the presentation computer — run a sync");
  const local = manifest.local.files[fileId];
  if (!local || local.status !== "synced") {
    throw new Error(`File "${f.displayName}" is not available locally (${local?.status ?? "not synced"})`);
  }
  const p = store.filePath(eventId, f);
  const st = await statOrNull(p);
  if (!st || st.size !== f.sizeBytes) throw new Error(`File "${f.displayName}" is missing or incomplete on disk`);
  const base = { eventId, fileId, itemId, name: f.displayName, category: f.category, mimeType: f.mimeType };

  if (f.mimeType === LINK_MIME) {
    const url = parseLinkFile(await readFile(p, "utf8"));
    if (!url) throw new Error(`Link "${f.displayName}" does not contain a valid web address`);
    return { manifest, path: p, file: { ...base, kind: "link", url } };
  }
  if (f.mimeType === "application/zip") {
    const entry = await ensureExtracted(p, store.packageDir(eventId, f));
    const url = `/web/${eventId}/${fileId}/${entry.split("/").map(encodeURIComponent).join("/")}`;
    return { manifest, path: p, file: { ...base, kind: "package", url } };
  }
  return { manifest, path: p, file: { ...base, kind: "file", url: `/files/${eventId}/${fileId}` } };
}

/**
 * The event's transition video, when it is stored on this computer (named by
 * its checksum, which was verified when it downloaded). Null otherwise.
 */
export async function resolveTransition(store: LocalStore, eventId: string): Promise<{ url: string; mimeType: string; path: string } | null> {
  const manifest = await store.readManifest(eventId).catch(() => null);
  const t = manifest?.transition;
  if (!t) return null;
  const p = store.transitionPath(eventId, t);
  const st = await statOrNull(p);
  if (st?.size !== t.sizeBytes) return null;
  return { url: `/transition/${eventId}`, mimeType: t.mimeType, path: p };
}

/** The item's other verified image files, in item order (slideshow playlist). */
export async function resolvePlaylist(store: LocalStore, manifest: LocalManifest, itemId: string): Promise<ResolvedFile[]> {
  const item = manifest.items.find((i) => i.id === itemId);
  if (!item) return [];
  const out: ResolvedFile[] = [];
  for (const fid of item.fileIds) {
    const f = manifest.files.find((x) => x.fileId === fid);
    if (!f || f.category !== "image" || manifest.local.files[fid]?.status !== "synced") continue;
    out.push({ eventId: manifest.event.id, fileId: fid, itemId, name: f.displayName, category: f.category, mimeType: f.mimeType, kind: "file", url: `/files/${manifest.event.id}/${fid}` });
  }
  return out;
}

/** Streams a local file with single-range support (video seeking needs it). */
export async function sendFile(req: IncomingMessage, res: ServerResponse, filePath: string, mimeType: string) {
  const st = await statOrNull(filePath);
  if (!st) {
    res.writeHead(404).end();
    return;
  }
  const size = st.size;
  const headers: Record<string, string | number> = {
    "content-type": mimeType,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  const range = req.headers.range;
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (!m[1]) end = size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { "content-range": `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, "content-length": size });
  if (req.method === "HEAD" || size === 0) return void res.end();
  createReadStream(filePath).pipe(res);
}
