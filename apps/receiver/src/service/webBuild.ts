import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Bundles the display (viewer) and control web apps into `outDir`. Everything is local: no CDN, works offline. */
export async function buildWeb(outDir: string): Promise<void> {
  const { build } = await import("esbuild");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webSrc = path.resolve(here, "../../web");
  await mkdir(outDir, { recursive: true });
  await build({
    entryPoints: { display: path.join(webSrc, "display.ts"), control: path.join(webSrc, "control.ts") },
    outdir: outDir,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    sourcemap: false,
    logLevel: "error",
  });
  for (const f of ["display.html", "control.html", "styles.css"]) {
    await copyFile(path.join(webSrc, f), path.join(outDir, f));
  }
  const require = createRequire(import.meta.url);
  const pdfjsDir = path.dirname(require.resolve("pdfjs-dist/package.json"));
  await copyFile(path.join(pdfjsDir, "build", "pdf.worker.min.mjs"), path.join(outDir, "pdf.worker.min.mjs"));
}
