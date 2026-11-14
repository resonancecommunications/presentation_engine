import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureExtracted, findEntry, injectHelper, PACKAGE_LIMITS, safeEntryPath } from "../src/service/webPackages.ts";
import { makeWebPackage, makeZip } from "./fixtures.ts";

const tmp = () => mkdtempSync(path.join(tmpdir(), "resonance-pkg-"));

describe("web packages", () => {
  it("rejects unsafe entry names (zip-slip)", () => {
    expect(safeEntryPath("site/index.html")).toBe("site/index.html");
    expect(safeEntryPath("dir/")).toBeNull();
    expect(safeEntryPath("__MACOSX/x")).toBeNull();
    for (const bad of ["../evil.sh", "a/../../evil", "/etc/passwd", "C:/Windows/x", "a\\..\\..\\b", "a//b"]) {
      expect(() => safeEntryPath(bad)).toThrow(/Unsafe/);
    }
  });

  it("finds the entry page", () => {
    expect(findEntry(["index.html", "a/index.html"])).toBe("index.html");
    expect(findEntry(["site/index.html", "site/js/a.js"])).toBe("site/index.html");
    expect(findEntry(["deck/slides.html", "deck/x/deep.html"])).toBe("deck/slides.html");
    expect(() => findEntry(["a.js", "b.css"])).toThrow(/no HTML/);
  });

  it("extracts once, atomically, and skips junk", async () => {
    const dir = tmp();
    const zip = path.join(dir, "p.zip");
    await writeFile(zip, makeWebPackage());
    const dest = path.join(dir, "out");
    expect(await ensureExtracted(zip, dest)).toBe("site/index.html");
    expect(await readFile(path.join(dest, "site/data.json"), "utf8")).toContain("package data ok");
    await expect(readFile(path.join(dest, "__MACOSX/site/._index.html"))).rejects.toThrow();
    // second call uses the marker (even if the zip vanished)
    await writeFile(zip, "corrupted");
    expect(await ensureExtracted(zip, dest)).toBe("site/index.html");
  });

  it("refuses traversal and oversized packages", async () => {
    const dir = tmp();
    const evil = path.join(dir, "evil.zip");
    await writeFile(evil, makeZip({ "index.html": "<p>x</p>", "../../escape.txt": "pwned" }));
    await expect(ensureExtracted(evil, path.join(dir, "o1"))).rejects.toThrow(/Unsafe/);
    await expect(readFile(path.join(dir, "..", "escape.txt"))).rejects.toThrow();

    const many = path.join(dir, "many.zip");
    await writeFile(many, makeZip(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}.html`, "x"]))));
    const saved = PACKAGE_LIMITS.maxEntries;
    PACKAGE_LIMITS.maxEntries = 10;
    try {
      await expect(ensureExtracted(many, path.join(dir, "o2"))).rejects.toThrow(/too many files/);
    } finally {
      PACKAGE_LIMITS.maxEntries = saved;
    }
    const broken = path.join(dir, "broken.zip");
    await writeFile(broken, "PK\u0003\u0004 not really a zip");
    await expect(ensureExtracted(broken, path.join(dir, "o3"))).rejects.toThrow(/could not be read/);
  });

  it("injects the navigation helper", () => {
    expect(injectHelper("<html><head><title>x</title></head></html>")).toBe(
      '<html><head><script src="/assets/web-helper.js"></script><title>x</title></head></html>',
    );
    expect(injectHelper("<h1>bare</h1>")).toBe('<script src="/assets/web-helper.js"></script><h1>bare</h1>');
  });
});
