import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lockDataDir } from "@/db/client";

describe("embedded database lock", () => {
  const dir = () => path.join(mkdtempSync(path.join(tmpdir(), "resonance-lock-")), "pglite");

  it("claims a free database directory for this process", () => {
    const d = dir();
    lockDataDir(d);
    expect(JSON.parse(readFileSync(`${d}.lock`, "utf8")).pid).toBe(process.pid);
    lockDataDir(d); // the same process again (hot reload): fine
  });

  it("refuses while another running process holds it", () => {
    const d = dir();
    writeFileSync(`${d}.lock`, JSON.stringify({ pid: process.ppid, startedAt: "earlier" }));
    expect(() => lockDataDir(d)).toThrow(/already open in another process/);
  });

  it("takes over a stale lock left by a process that is gone", () => {
    const d = dir();
    writeFileSync(`${d}.lock`, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    lockDataDir(d);
    expect(JSON.parse(readFileSync(`${d}.lock`, "utf8")).pid).toBe(process.pid);
  });
});
