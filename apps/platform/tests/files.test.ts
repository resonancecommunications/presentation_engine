import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { eventManifestSchema } from "@resonance/shared";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getWorkspace } from "@/app/api/events/[id]/route";
import { POST as setEventStatus } from "@/app/api/events/[id]/status/route";
import { POST as createItem } from "@/app/api/events/[id]/items/route";
import { GET as listFiles, POST as upload } from "@/app/api/events/[id]/files/route";
import { PUT as setItemFiles } from "@/app/api/events/[id]/items/[itemId]/files/route";
import { GET as manifest } from "@/app/api/events/[id]/manifest/route";
import { DELETE as deleteFile, GET as getFile, PATCH as renameFile } from "@/app/api/files/[fileId]/route";
import { POST as uploadVersion } from "@/app/api/files/[fileId]/versions/route";
import { GET as content } from "@/app/api/files/[fileId]/content/route";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let eventId: string;

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db)).cookie;
  const res = await call(createEvent, {
    body: { title: "Gala", startsAt: "2026-12-01T09:00:00Z", endsAt: "2026-12-01T17:00:00Z" },
    cookie,
  });
  eventId = res.data.event.id;
});

async function uploadFile(name: string, bytes: Buffer, event = eventId) {
  return call(upload, {
    raw: bytes,
    params: { id: event },
    cookie,
    url: `http://localhost:3000/api/events/${event}/files?filename=${encodeURIComponent(name)}`,
  });
}

const versionUrl = (fileId: string, name: string) =>
  `http://localhost:3000/api/files/${fileId}/versions?filename=${encodeURIComponent(name)}`;

describe("file upload", () => {
  it("stores a file with checksum, size, category and version 1", async () => {
    const bytes = SAMPLES.mp4();
    const res = await uploadFile("Intro Video.mp4", bytes);
    expect(res.status).toBe(201);
    expect(res.data.file).toMatchObject({
      displayName: "Intro Video.mp4",
      category: "video",
      currentVersion: 1,
      current: { version: 1, originalName: "Intro Video.mp4", mimeType: "video/mp4", sizeBytes: bytes.length, sha256: sha(bytes) },
    });
  });

  it("rejects unsupported extensions, mismatched content and empty files", async () => {
    expect((await uploadFile("tool.exe", SAMPLES.exe())).status).toBe(415);
    const disguised = await uploadFile("slides.pdf", SAMPLES.exe());
    expect(disguised.status).toBe(415);
    expect(disguised.data.error.code).toBe("content_mismatch");
    expect((await uploadFile("deck.pptx", SAMPLES.pdf())).status).toBe(415);
    expect((await uploadFile("empty.pdf", Buffer.alloc(0))).status).toBe(400);
    // nothing was recorded
    expect((await call(listFiles, { params: { id: eventId }, cookie })).data.files).toHaveLength(0);
  });

  it("requires a filename and strips path components", async () => {
    const noName = await call(upload, { raw: SAMPLES.pdf(), params: { id: eventId }, cookie, url: `http://localhost:3000/x` });
    expect(noName.status).toBe(400);
    const res = await uploadFile("../../secret/Run Sheet.pdf", SAMPLES.pdf());
    expect(res.data.file.displayName).toBe("Run Sheet.pdf");
  });

  it("enforces the maximum upload size", async () => {
    process.env.MAX_UPLOAD_BYTES = "500";
    try {
      const res = await uploadFile("big.mp4", SAMPLES.mp4(2, 2000));
      expect(res.status).toBe(413);
    } finally {
      delete process.env.MAX_UPLOAD_BYTES;
    }
  });

  it("refuses uploads to archived events", async () => {
    for (const s of ["in_preparation", "ready", "live", "completed", "archived"]) {
      await call(setEventStatus, { body: { status: s }, params: { id: eventId }, cookie });
    }
    expect((await uploadFile("a.pdf", SAMPLES.pdf())).status).toBe(422);
  });

  it("requires authentication", async () => {
    const res = await call(upload, { raw: SAMPLES.pdf(), params: { id: eventId }, url: "http://localhost:3000/x?filename=a.pdf" });
    expect(res.status).toBe(401);
  });
});

describe("file versions", () => {
  it("adds versions, keeps history, and rejects identical or different-kind uploads", async () => {
    const v1 = SAMPLES.mp4(1);
    const v2 = SAMPLES.mp4(2);
    const { data } = await uploadFile("clip.mp4", v1);
    const fileId = data.file.id;

    const up = await call(uploadVersion, { raw: v2, params: { fileId }, cookie, url: versionUrl(fileId, "clip-final.mp4") });
    expect(up.status).toBe(201);
    expect(up.data.file.currentVersion).toBe(2);
    expect(up.data.file.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(up.data.file.current.sha256).toBe(sha(v2));
    expect(up.data.file.displayName).toBe("clip.mp4");

    const same = await call(uploadVersion, { raw: v2, params: { fileId }, cookie, url: versionUrl(fileId, "clip.mp4") });
    expect(same.status).toBe(409);
    const otherKind = await call(uploadVersion, { raw: SAMPLES.pdf(), params: { fileId }, cookie, url: versionUrl(fileId, "doc.pdf") });
    expect(otherKind.status).toBe(422);

    // both versions remain downloadable
    const old = await call(content, { params: { fileId }, cookie, url: `http://localhost:3000/c?version=1` });
    expect(sha(old.bytes)).toBe(sha(v1));
    const cur = await call(content, { params: { fileId }, cookie, url: `http://localhost:3000/c` });
    expect(sha(cur.bytes)).toBe(sha(v2));
    expect(cur.headers.get("x-file-version")).toBe("2");
  });
});

describe("file download", () => {
  it("serves full content, byte ranges, ETags and safe headers", async () => {
    const bytes = SAMPLES.mp4(7, 5000);
    const fileId = (await uploadFile("v.mp4", bytes)).data.file.id;
    const url = "http://localhost:3000/c";

    const full = await call(content, { params: { fileId }, cookie, url });
    expect(full.status).toBe(200);
    expect(full.bytes.equals(bytes)).toBe(true);
    expect(full.headers.get("etag")).toBe(`"${sha(bytes)}"`);
    expect(full.headers.get("content-disposition")).toContain("attachment");
    expect(full.headers.get("content-security-policy")).toContain("sandbox");

    const part = await call(content, { params: { fileId }, cookie, url, headers: { range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 100-199/${bytes.length}`);
    expect(part.bytes.equals(bytes.subarray(100, 200))).toBe(true);

    const tail = await call(content, { params: { fileId }, cookie, url, headers: { range: "bytes=-10" } });
    expect(tail.bytes.equals(bytes.subarray(-10))).toBe(true);
    const open = await call(content, { params: { fileId }, cookie, url, headers: { range: `bytes=${bytes.length - 5}-` } });
    expect(open.bytes.length).toBe(5);

    const bad = await call(content, { params: { fileId }, cookie, url, headers: { range: `bytes=${bytes.length + 10}-` } });
    expect(bad.status).toBe(416);

    const cached = await call(content, { params: { fileId }, cookie, url, headers: { "if-none-match": `"${sha(bytes)}"` } });
    expect(cached.status).toBe(304);

    expect((await call(content, { params: { fileId }, url })).status).toBe(401);
  });
});

describe("files and program items", () => {
  it("assigns ordered files to items, exposes them in the workspace, rename and delete", async () => {
    const item = (
      await call(createItem, {
        body: { title: "Keynote", plannedStart: "2026-12-01T10:00:00Z", durationMinutes: 30 },
        params: { id: eventId },
        cookie,
      })
    ).data.item;
    const deck = (await uploadFile("deck.pptx", SAMPLES.pptx())).data.file;
    const video = (await uploadFile("intro.mp4", SAMPLES.mp4())).data.file;

    const set = await call(setItemFiles, {
      method: "PUT",
      body: { fileIds: [video.id, deck.id] },
      params: { id: eventId, itemId: item.id },
      cookie,
    });
    expect(set.status).toBe(200);

    let ws = await call(getWorkspace, { params: { id: eventId }, cookie });
    expect(ws.data.items[0].fileIds).toEqual([video.id, deck.id]);
    expect(ws.data.files).toHaveLength(2);
    expect(ws.data.files.find((f: { id: string }) => f.id === deck.id).itemIds).toEqual([item.id]);

    const renamed = await call(renameFile, { method: "PATCH", body: { displayName: "Keynote deck" }, params: { fileId: deck.id }, cookie });
    expect(renamed.data.file.displayName).toBe("Keynote deck");

    expect((await call(deleteFile, { method: "DELETE", params: { fileId: video.id }, cookie })).status).toBe(204);
    ws = await call(getWorkspace, { params: { id: eventId }, cookie });
    expect(ws.data.items[0].fileIds).toEqual([deck.id]);
    expect((await call(getFile, { params: { fileId: video.id }, cookie })).status).toBe(404);
    expect((await call(content, { params: { fileId: video.id }, cookie })).status).toBe(404);
  });

  it("refuses to assign files from another event", async () => {
    const item = (
      await call(createItem, {
        body: { title: "A", plannedStart: "2026-12-01T10:00:00Z", durationMinutes: 5 },
        params: { id: eventId },
        cookie,
      })
    ).data.item;
    const other = (
      await call(createEvent, { body: { title: "Other", startsAt: "2026-12-02T09:00:00Z", endsAt: "2026-12-02T10:00:00Z" }, cookie })
    ).data.event;
    const foreign = (await uploadFile("x.pdf", SAMPLES.pdf(), other.id)).data.file;
    const res = await call(setItemFiles, {
      method: "PUT",
      body: { fileIds: [foreign.id] },
      params: { id: eventId, itemId: item.id },
      cookie,
    });
    expect(res.status).toBe(422);
  });
});

describe("event manifest", () => {
  it("describes items and current file versions, with a revision that tracks content changes", async () => {
    const item = (
      await call(createItem, {
        body: { title: "Keynote", plannedStart: "2026-12-01T10:00:00Z", durationMinutes: 30 },
        params: { id: eventId },
        cookie,
      })
    ).data.item;
    const pdf = (await uploadFile("agenda.pdf", SAMPLES.pdf())).data.file;
    const img = (await uploadFile("logo.png", SAMPLES.png())).data.file;
    await call(setItemFiles, { method: "PUT", body: { fileIds: [pdf.id] }, params: { id: eventId, itemId: item.id }, cookie });

    const m1 = await call(manifest, { params: { id: eventId }, cookie });
    expect(m1.status).toBe(200);
    const parsed = eventManifestSchema.parse(m1.data);
    expect(parsed.items[0]!.fileIds).toEqual([pdf.id]);
    const byId = Object.fromEntries(parsed.files.map((f) => [f.fileId, f]));
    expect(byId[pdf.id]).toMatchObject({ required: true, version: 1, category: "document", sha256: sha(SAMPLES.pdf()) });
    expect(byId[img.id]!.required).toBe(false);

    // revision is stable across calls and live status changes...
    const m2 = await call(manifest, { params: { id: eventId }, cookie });
    expect(m2.data.revision).toBe(m1.data.revision);
    // ...and changes on a new file version
    const png2 = Buffer.concat([SAMPLES.png(), Buffer.from("v2")]);
    await call(uploadVersion, { raw: png2, params: { fileId: img.id }, cookie, url: versionUrl(img.id, "logo.png") });
    const m3 = await call(manifest, { params: { id: eventId }, cookie });
    expect(m3.data.revision).not.toBe(m1.data.revision);
    expect(m3.data.files.find((f: { fileId: string }) => f.fileId === img.id).version).toBe(2);
  });
});

describe("web links", () => {
  it("stores a link as a versioned link file and includes it in the manifest", async () => {
    const { POST: createLink } = await import("@/app/api/events/[id]/links/route");
    const { POST: updateLink } = await import("@/app/api/files/[fileId]/link/route");
    const bad = await call(createLink, { body: { title: "Poll", url: "javascript:alert(1)" }, params: { id: eventId }, cookie });
    expect(bad.status).toBe(400);

    const res = await call(createLink, { body: { title: "Live poll", url: "https://poll.example.com/room/42" }, params: { id: eventId }, cookie });
    expect(res.status).toBe(201);
    const link = res.data.file;
    expect(link).toMatchObject({ displayName: "Live poll", category: "web_content", current: { mimeType: "text/uri-list", originalName: "Live poll.url" } });
    const body = await call(content, { params: { fileId: link.id }, cookie });
    expect(body.bytes.toString()).toBe("https://poll.example.com/room/42");

    const v2 = await call(updateLink, { body: { url: "https://poll.example.com/room/43" }, params: { fileId: link.id }, cookie });
    expect(v2.data.file.currentVersion).toBe(2);
    const m = await call(manifest, { params: { id: eventId }, cookie });
    expect(m.data.files[0]).toMatchObject({ mimeType: "text/uri-list", version: 2 });

    // a non-link file cannot be "updated" as a link
    const pdf = (await uploadFile("a.pdf", SAMPLES.pdf())).data.file;
    expect((await call(updateLink, { body: { url: "https://x.example" }, params: { fileId: pdf.id }, cookie })).status).toBe(422);
  });

  it("accepts uploaded Windows .url shortcuts and rejects fake ones", async () => {
    const ok = await uploadFile("Sponsor.url", Buffer.from("[InternetShortcut]\r\nURL=https://sponsor.example/\r\n"));
    expect(ok.status).toBe(201);
    expect((await uploadFile("evil.url", Buffer.from("[InternetShortcut]\r\nURL=file:///C:/Windows/system32\r\n"))).status).toBe(415);
  });
});
