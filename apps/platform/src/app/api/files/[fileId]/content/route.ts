import { z } from "zod";
import { route } from "@/server/http";
import { AppError } from "@/server/errors";
import { getStorage } from "@/server/storage/storage";
import { getVersionForDownload } from "@/server/services/files";
import { assertDeviceAssigned } from "@/server/services/devices";

/**
 * Streams a file version. Supports single byte ranges (video seeking in
 * previews, resumable downloads on the receiver) and ETag = SHA-256.
 * Content is always served as an attachment inside a CSP sandbox so uploaded
 * HTML/SVG can never run script on the platform origin.
 */
export const GET = route<{ fileId: string }>("user_or_device", async ({ req, db, params, device }) => {
  const url = new URL(req.url);
  const versionParam = url.searchParams.get("version");
  const version = versionParam ? z.coerce.number().int().min(1).parse(versionParam) : undefined;
  const { file, version: v } = await getVersionForDownload(db, z.uuid().parse(params.fileId), version);
  if (device) await assertDeviceAssigned(db, device.id, file.eventId);

  const storage = getStorage();
  const size = await storage.size(v.storageKey);
  if (size === null) throw new AppError(500, "storage_missing", "File content is missing from storage");

  const etag = `"${v.sha256}"`;
  const headers = new Headers({
    "content-type": v.mimeType,
    "accept-ranges": "bytes",
    etag,
    "x-checksum-sha256": v.sha256,
    "x-file-version": String(v.version),
    "cache-control": "private, max-age=31536000, immutable",
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(v.originalName)}`,
    "content-security-policy": "sandbox; default-src 'none'",
    "x-content-type-options": "nosniff",
  });

  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });

  const range = req.headers.get("range");
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    let start: number;
    let end: number;
    if (!m || (m[1] === "" && m[2] === "")) {
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    }
    if (m[1] === "") {
      // suffix range: last N bytes
      start = Math.max(0, size - Number(m[2]));
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    }
    headers.set("content-range", `bytes ${start}-${end}/${size}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(storage.read(v.storageKey, { start, end }), { status: 206, headers });
  }

  headers.set("content-length", String(size));
  if (size === 0) return new Response(null, { status: 200, headers });
  return new Response(storage.read(v.storageKey), { status: 200, headers });
});
