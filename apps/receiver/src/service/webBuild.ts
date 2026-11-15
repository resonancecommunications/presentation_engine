import { copyFile, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Bundles the display (viewer) and control web apps into `outDir`. Everything is local: no CDN, works offline. */
export async function buildWeb(outDir: string): Promise<void> {
  const { build } = await import("esbuild");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webSrc = path.resolve(here, "../../web");
  await mkdir(outDir, { recursive: true });
  await rm(path.join(outDir, "chunks"), { recursive: true, force: true }); // stale hashed chunks
  await rm(path.join(outDir, "fonts"), { recursive: true, force: true });
  await build({
    entryPoints: {
      display: path.join(webSrc, "display.ts"),
      control: path.join(webSrc, "control.ts"),
    },
    outdir: outDir,
    bundle: true,
    // Heavy renderers (PDF.js, PowerPoint) load on demand as separate chunks.
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    sourcemap: false,
    logLevel: "error",
  });
  // Injected into uploaded web content as a classic script: standalone IIFE.
  await build({
    entryPoints: [path.join(webSrc, "web-helper.ts")],
    outfile: path.join(outDir, "web-helper.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: true,
    logLevel: "error",
  });
  // Styles: the shared Resonance design system (@resonance/ui) plus the brand
  // fonts, bundled next to the page so nothing is fetched from the internet.
  await build({
    entryPoints: [path.join(webSrc, "styles.css")],
    outfile: path.join(outDir, "styles.css"),
    bundle: true,
    loader: { ".woff2": "file", ".woff": "empty" },
    assetNames: "fonts/[name]-[hash]",
    minify: true,
    logLevel: "error",
  });
  for (const f of ["display.html", "control.html"]) {
    await copyFile(path.join(webSrc, f), path.join(outDir, f));
  }
  const require = createRequire(import.meta.url);
  const pdfjsDir = path.dirname(require.resolve("pdfjs-dist/package.json"));
  await copyFile(path.join(pdfjsDir, "build", "pdf.worker.min.mjs"), path.join(outDir, "pdf.worker.min.mjs"));
  // Module build for the PowerPoint renderer's optional EMF/PDF preview fallback.
  await copyFile(path.join(pdfjsDir, "build", "pdf.min.mjs"), path.join(outDir, "pdf.min.mjs"));
}
