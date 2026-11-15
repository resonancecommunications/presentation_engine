import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { POST as setStatus } from "@/app/api/events/[id]/status/route";
import { GET as getReport } from "@/app/api/events/[id]/report/route";
import { PUT as putNote } from "@/app/api/events/[id]/report/notes/route";
import { POST as addPhoto } from "@/app/api/events/[id]/report/photos/route";
import { DELETE as delPhoto, GET as getPhoto, PATCH as patchPhoto } from "@/app/api/events/[id]/report/photos/[photoId]/route";
import { GET as activity } from "@/app/api/events/[id]/activity/route";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let eventId: string;
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(256, 7)]);

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db, "coordinator")).cookie;
  eventId = (await call(createEvent, { body: { title: "Summit", startsAt: "2026-12-01T09:00:00Z", endsAt: "2026-12-02T17:00:00Z" }, cookie })).data.event.id;
});

const report = async () => (await call(getReport, { params: { id: eventId }, cookie })).data;

describe("event report", () => {
  it("keeps one note per day and one for the whole event; an empty note clears it", async () => {
    expect(await report()).toEqual({ notes: [], photos: [] });
    expect((await call(putNote, { method: "PUT", params: { id: eventId }, cookie, body: { day: "2026-12-01", body: " Day one went well. " } })).status).toBe(200);
    await call(putNote, { method: "PUT", params: { id: eventId }, cookie, body: { day: "", body: "Overall: on time." } });
    await call(putNote, { method: "PUT", params: { id: eventId }, cookie, body: { day: "2026-12-01", body: "Day one went very well." } });
    const r = await report();
    expect(r.notes.map((n: { day: string; body: string }) => [n.day, n.body])).toEqual([
      ["", "Overall: on time."],
      ["2026-12-01", "Day one went very well."],
    ]);
    expect(r.notes[0].updatedByName).toBeTruthy();
    await call(putNote, { method: "PUT", params: { id: eventId }, cookie, body: { day: "", body: "   " } });
    expect((await report()).notes).toHaveLength(1);
    expect((await call(putNote, { method: "PUT", params: { id: eventId }, cookie, body: { day: "1 Dec", body: "x" } })).status).toBe(400);
  });

  it("stores photos (JPEG, PNG, WebP only), serves them inline and lets them be captioned, moved and removed", async () => {
    const up = (raw: Buffer, day = "2026-12-01") => call(addPhoto, { params: { id: eventId }, cookie, raw, url: `http://localhost:3000/x?day=${day}&filename=a.jpg` });
    const a = await up(jpeg());
    expect(a.status).toBe(201);
    expect(a.data.photo).toMatchObject({ day: "2026-12-01", mimeType: "image/jpeg", caption: null });
    expect((await up(SAMPLES.png(), "")).status).toBe(201);
    expect((await up(SAMPLES.pdf())).status).toBe(415);
    expect((await up(jpeg(), "tomorrow")).status).toBe(400);

    const photoId = a.data.photo.id;
    const img = await call(getPhoto, { params: { id: eventId, photoId }, cookie });
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    expect(img.headers.get("content-security-policy")).toContain("sandbox");
    expect(img.bytes.equals(jpeg())).toBe(true);

    await call(patchPhoto, { method: "PATCH", params: { id: eventId, photoId }, cookie, body: { caption: "Keynote stage", day: "2026-12-02" } });
    expect((await report()).photos.find((p: { id: string }) => p.id === photoId)).toMatchObject({ caption: "Keynote stage", day: "2026-12-02" });

    expect((await call(delPhoto, { method: "DELETE", params: { id: eventId, photoId }, cookie })).status).toBe(200);
    expect((await report()).photos).toHaveLength(1);
    expect((await call(getPhoto, { params: { id: eventId, photoId }, cookie })).status).toBe(404);

    const acts = (await call(activity, { params: { id: eventId }, cookie })).data.activity.map((x: { action: string }) => x.action);
    expect(acts).toEqual(expect.arrayContaining(["report.photo_added", "report.photo_removed"]));
  });

  it("is read-only once the event is archived, and needs a signed-in user", async () => {
    for (const s of ["in_preparation", "ready", "live", "completed"]) await call(setStatus, { params: { id: eventId }, cookie, body: { status: s } });
    // still editable when completed: that is when the final report is written
    expect((await call(putNote, { method: "PUT", params: { id: eventId }, cookie, body: { day: "", body: "Final." } })).status).toBe(200);
    await call(setStatus, { params: { id: eventId }, cookie, body: { status: "archived" } });
    expect((await call(putNote, { method: "PUT", params: { id: eventId }, cookie, body: { day: "", body: "Late edit" } })).status).toBe(422);
    expect((await call(addPhoto, { params: { id: eventId }, cookie, raw: jpeg(), url: "http://localhost:3000/x?day=" })).status).toBe(422);
    expect((await report()).notes[0].body).toBe("Final.");
    expect((await call(getReport, { params: { id: eventId } })).status).toBe(401);
  });
});
