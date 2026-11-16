import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { DELETE as delOwn, GET as eventTransition, PATCH as setMode, PUT as putOwn } from "@/app/api/events/[id]/transition/route";
import { GET as content } from "@/app/api/transitions/[transitionId]/content/route";
import { GET as manifest } from "@/app/api/events/[id]/manifest/route";
import { POST as createDevice } from "@/app/api/devices/route";
import { PUT as assignDevices } from "@/app/api/events/[id]/devices/route";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let admin: string;
let eventId: string;

const soon = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const up = (name: string) => `http://localhost:3000/x?filename=${encodeURIComponent(name)}`;
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db)).cookie;
  admin = (await createUserAndLogin(db, "admin")).cookie;
  eventId = (await call(createEvent, { body: { title: "Gala", startsAt: soon(1), endsAt: soon(1.3) }, cookie })).data.event.id;
});

async function device(event = eventId) {
  const { device, token } = (await call(createDevice, { body: { name: "Stage PC" }, cookie: admin })).data;
  await call(assignDevices, { method: "PUT", body: { deviceIds: [device.id] }, params: { id: event }, cookie });
  return token as string;
}
const upload = (raw: Buffer, name: string, who = admin, event = eventId) => call(putOwn, { method: "PUT", raw, params: { id: event }, cookie: who, url: up(name) });

describe("the event's transition video", () => {
  it("is off until an administrator uploads a video; uploading turns it on and reaches the manifest", async () => {
    const token = await device();
    expect((await call(eventTransition, { params: { id: eventId }, cookie })).data.transition).toEqual({ mode: "off", own: null });
    const before = (await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data;
    expect(before.transition).toBeNull();

    // only administrators upload; only videos
    expect((await upload(SAMPLES.mp4(), "sting.mp4", cookie)).status).toBe(403);
    expect((await upload(SAMPLES.png(), "logo.png")).status).toBe(415);
    // custom needs a video
    expect((await call(setMode, { method: "PATCH", body: { mode: "custom" }, params: { id: eventId }, cookie })).status).toBe(422);

    const own = (await upload(SAMPLES.mp4(), "sting.mp4")).data.transition;
    expect(own).toMatchObject({ mode: "custom", own: { originalName: "sting.mp4", mimeType: "video/mp4" } });
    const after = (await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data;
    expect(after.transition).toMatchObject({ id: own.own.id, downloadUrl: `/api/transitions/${own.own.id}/content` });
    expect(after.revision).not.toBe(before.revision);

    // the computer downloads it (with ranges, like event files)
    const full = await call(content, { params: { transitionId: own.own.id }, headers: bearer(token) });
    expect(full.status).toBe(200);
    expect(full.bytes.equals(SAMPLES.mp4())).toBe(true);
    expect((await call(content, { params: { transitionId: own.own.id }, headers: { ...bearer(token), range: "bytes=0-3" } })).status).toBe(206);

    // replacing it changes the manifest; the old video is gone
    const replaced = (await upload(SAMPLES.mp4(7), "sting2.mp4")).data.transition.own;
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data.transition.id).toBe(replaced.id);
    expect((await call(content, { params: { transitionId: own.own.id }, headers: bearer(token) })).status).toBe(404);
  });

  it("anyone on staff turns it off and on again; removing the video turns it off", async () => {
    const token = await device();
    await upload(SAMPLES.mp4(), "sting.mp4");
    expect((await call(setMode, { method: "PATCH", body: { mode: "off" }, params: { id: eventId }, cookie })).data.transition.mode).toBe("off");
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data.transition).toBeNull();
    expect((await call(setMode, { method: "PATCH", body: { mode: "custom" }, params: { id: eventId }, cookie })).data.transition.mode).toBe("custom");
    expect((await call(setMode, { method: "PATCH", body: { mode: "default" }, params: { id: eventId }, cookie })).status).toBe(400); // no such option any more

    expect((await call(delOwn, { method: "DELETE", params: { id: eventId }, cookie })).status).toBe(403);
    expect((await call(delOwn, { method: "DELETE", params: { id: eventId }, cookie: admin })).data.transition).toEqual({ mode: "off", own: null });
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data.transition).toBeNull();
  });

  it("a computer downloads only the transition of an event it is assigned to", async () => {
    const other = (await call(createEvent, { body: { title: "Other", startsAt: soon(2), endsAt: soon(2.3) }, cookie })).data.event.id;
    const own = (await upload(SAMPLES.mp4(5), "other.mp4", admin, other)).data.transition.own;
    const token = await device(eventId);
    expect((await call(content, { params: { transitionId: own.id }, headers: bearer(token) })).status).toBe(403);
    expect((await call(content, { params: { transitionId: own.id }, cookie })).status).toBe(200); // staff preview / download
  });
});
