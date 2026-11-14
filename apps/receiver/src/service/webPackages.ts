import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";
import { statOrNull } from "../localStore.ts";

/**
 * Extraction of ZIP web packages (HTML5 presentations, microsites) for the
 * viewer. Runs only on files whose checksum already verified. Guards against
 * zip-slip (paths escaping the folder) and zip bombs (entry/size limits).
 */

export const PACKAGE_LIMITS = {
  maxCompressedBytes: 1024 ** 3, // 1 GiB
  maxEntries: 10_000,
  maxTotalUncompressedBytes: 2 * 1024 ** 3,
};
const MARKER = ".resonance-package.json";

export class PackageError extends Error {}

/** Safe relative path for a zip entry, or null for entries to skip (directories). Throws on unsafe names. */
export function safeEntryPath(name: string): string | null {
  const n = name.replace(/\\/g, "/");
  if (n.endsWith("/")) return null;
  if (n.startsWith("/") || /^[A-Za-z]:/.test(n) || n.split("/").some((seg) => seg === ".." || seg === "")) {
    throw new PackageError(`Unsafe path in package: ${name}`);
  }
  if (n.startsWith("__MACOSX/") || n.split("/").pop() === ".DS_Store") return null;
  return n;
}

/** Picks the page to open: index.html at the root or inside a single top-level folder, else the shallowest .html. */
export function findEntry(paths: string[]): string {
  const lower = new Map(paths.map((p) => [p.toLowerCase(), p]));
  if (lower.has("index.html")) return lower.get("index.html")!;
  if (lower.has("index.htm")) return lower.get("index.htm")!;
  const tops = new Set(paths.map((p) => p.split("/")[0]));
  if (tops.size === 1) {
    const [top] = [...tops];
    for (const name of ["index.html", "index.htm"]) {
      const hit = lower.get(`${top}/${name}`.toLowerCase());
      if (hit) return hit;
    }
  }
  const html = paths.filter((p) => /\.html?$/i.test(p)).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  if (!html.length) throw new PackageError("The package contains no HTML page");
  return html[0]!;
}

/**
 * Ensures `zipPath` is extracted into `destDir` (atomic: temp dir + rename) and
 * returns the entry page path relative to destDir.
 */
export async function ensureExtracted(zipPath: string, destDir: string): Promise<string> {
  const marker = await readFile(path.join(destDir, MARKER), "utf8").catch(() => null);
  if (marker) return (JSON.parse(marker) as { entry: string }).entry;

  const st = await statOrNull(zipPath);
  if (!st) throw new PackageError("Package file is missing");
  if (st.size > PACKAGE_LIMITS.maxCompressedBytes) throw new PackageError("Package is too large to extract (over 1 GB)");

  let count = 0;
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(await readFile(zipPath)), {
      filter: (f) => {
        if (++count > PACKAGE_LIMITS.maxEntries) throw new PackageError("Package has too many files");
        total += f.originalSize;
        if (total > PACKAGE_LIMITS.maxTotalUncompressedBytes) throw new PackageError("Package expands to more than 2 GB");
        return safeEntryPath(f.name) !== null;
      },
    });
  } catch (err) {
    if (err instanceof PackageError) throw err;
    throw new PackageError(`The ZIP package could not be read: ${(err as Error).message}`);
  }

  const paths = Object.keys(files).map((n) => safeEntryPath(n)!);
  const entry = findEntry(paths);
  const tmp = `${destDir}.tmp-${process.pid}-${Date.now()}`;
  await rm(tmp, { recursive: true, force: true });
  const root = path.resolve(tmp);
  for (const [name, data] of Object.entries(files)) {
    const rel = safeEntryPath(name)!;
    const target = path.resolve(root, rel);
    if (!target.startsWith(root + path.sep)) throw new PackageError(`Unsafe path in package: ${name}`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
  }
  await writeFile(path.join(tmp, MARKER), JSON.stringify({ entry }));
  await rm(destDir, { recursive: true, force: true });
  await mkdir(path.dirname(destDir), { recursive: true });
  await rename(tmp, destDir);
  return entry;
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  wasm: "application/wasm",
  pdf: "application/pdf",
};

export function contentTypeFor(p: string): string {
  return TYPES[p.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

/** Injects the remote-navigation helper into an HTML page. */
export function injectHelper(html: string): string {
  const tag = '<script src="/assets/web-helper.js"></script>';
  const m = /<head[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
  return tag + html;
}
