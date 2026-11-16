import { AppError } from "@/server/errors";
import { getStorage } from "./storage";

/**
 * Streams a stored file. Supports single byte ranges (video seeking, resumable
 * downloads on the receiver) and ETag = SHA-256. Always served as an
 * attachment inside a CSP sandbox, so uploaded HTML/SVG never runs on the
 * platform origin.
 */
export async function serveStored(
  req: Request,
  f: { storageKey: string; sha256: string; mimeType: string; originalName: string },
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const storage = getStorage();
  const size = await storage.size(f.storageKey);
  if (size === null) throw new AppError(500, "storage_missing", "File content is missing from storage");

  const etag = `"${f.sha256}"`;
  const headers = new Headers({
    "content-type": f.mimeType,
    "accept-ranges": "bytes",
    etag,
    "x-checksum-sha256": f.sha256,
    "cache-control": "private, max-age=31536000, immutable",
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.originalName)}`,
    "content-security-policy": "sandbox; default-src 'none'",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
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
    return new Response(storage.read(f.storageKey, { start, end }), { status: 206, headers });
  }

  headers.set("content-length", String(size));
  if (size === 0) return new Response(null, { status: 200, headers });
  return new Response(storage.read(f.storageKey), { status: 200, headers });
}
