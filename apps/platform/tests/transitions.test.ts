import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { DELETE as delDefault, GET as getDefault, PUT as putDefault } from "@/app/api/transitions/default/route";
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

describe("transition video between items", () => {
  it("administrators upload the default; it reaches the manifest and changes the revision", async () => {
    const token = await device();
    const before = (await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data;
    expect(before.transition).toBeNull();

    expect((await call(putDefault, { method: "PUT", raw: SAMPLES.mp4(), cookie, url: up("sting.mp4") })).status).toBe(403);
    expect((await call(putDefault, { method: "PUT", raw: SAMPLES.png(), cookie: admin, url: up("logo.png") })).status).toBe(415);
    const def = (await call(putDefault, { method: "PUT", raw: SAMPLES.mp4(), cookie: admin, url: up("sting.mp4") })).data.transition;
    expect(def).toMatchObject({ originalName: "sting.mp4", mimeType: "video/mp4" });
    expect((await call(getDefault, { cookie: admin })).data.transition.id).toBe(def.id);

    const after = (await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data;
    expect(after.transition).toMatchObject({ id: def.id, mimeType: "video/mp4", downloadUrl: `/api/transitions/${def.id}/content` });
    expect(after.revision).not.toBe(before.revision);

    // the computer downloads it (with ranges, like event files)
    const full = await call(content, { params: { transitionId: def.id }, headers: bearer(token) });
    expect(full.status).toBe(200);
    expect(full.bytes.equals(SAMPLES.mp4())).toBe(true);
    expect((await call(content, { params: { transitionId: def.id }, headers: { ...bearer(token), range: "bytes=0-3" } })).status).toBe(206);

    // replacing it changes the manifest again; the old video is gone
    const replaced = (await call(putDefault, { method: "PUT", raw: SAMPLES.mp4(7), cookie: admin, url: up("sting2.mp4") })).data.transition;
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data.transition.id).toBe(replaced.id);
    expect((await call(content, { params: { transitionId: def.id }, headers: bearer(token) })).status).toBe(404);

    await call(delDefault, { method: "DELETE", cookie: admin });
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data.transition).toBeNull();
  });

  it("an event uses the default, its own video, or none", async () => {
    const token = await device();
    const def = (await call(putDefault, { method: "PUT", raw: SAMPLES.mp4(), cookie: admin, url: up("default.mp4") })).data.transition;

    // coordinators switch between default and off only; administrators upload the event's own
    expect((await call(setMode, { method: "PATCH", body: { mode: "custom" }, params: { id: eventId }, cookie })).status).toBe(403);
    expect((await call(setMode, { method: "PATCH", body: { mode: "custom" }, params: { id: eventId }, cookie: admin })).status).toBe(422); // nothing uploaded yet
    expect((await call(putOwn, { method: "PUT", raw: SAMPLES.mp4(4), params: { id: eventId }, cookie, url: up("own.mp4") })).status).toBe(403);
    const own = (await call(putOwn, { method: "PUT", raw: SAMPLES.mp4(4), params: { id: eventId }, cookie: admin, url: up("own.mp4") })).data.transition;
    expect(own).toMatchObject({ mode: "custom", own: { originalName: "own.mp4" }, default: { id: def.id } });
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data.transition.id).toBe(own.own.id);

    expect((await call(setMode, { method: "PATCH", body: { mode: "off" }, params: { id: eventId }, cookie })).data.transition.mode).toBe("off");
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data.transition).toBeNull();
    await call(setMode, { method: "PATCH", body: { mode: "default" }, params: { id: eventId }, cookie });
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).data.transition.id).toBe(def.id);
    expect((await call(eventTransition, { params: { id: eventId }, cookie })).data.transition.mode).toBe("default");

    // removing the event's own video falls back to the default
    await call(setMode, { method: "PATCH", body: { mode: "custom" }, params: { id: eventId }, cookie: admin });
    expect((await call(delOwn, { method: "DELETE", params: { id: eventId }, cookie: admin })).data.transition.mode).toBe("default");
  });

  it("a computer downloads only the transition one of its events plays", async () => {
    const other = (await call(createEvent, { body: { title: "Other", startsAt: soon(2), endsAt: soon(2.3) }, cookie })).data.event.id;
    const own = (await call(putOwn, { method: "PUT", raw: SAMPLES.mp4(5), params: { id: other }, cookie: admin, url: up("other.mp4") })).data.transition.own;
    const token = await device(eventId);
    expect((await call(content, { params: { transitionId: own.id }, headers: bearer(token) })).status).toBe(403);
    expect((await call(content, { params: { transitionId: own.id }, cookie })).status).toBe(200); // staff preview
  });
});
