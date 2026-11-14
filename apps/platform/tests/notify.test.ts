import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { PATCH as patchEvent } from "@/app/api/events/[id]/route";
import { POST as createItem } from "@/app/api/events/[id]/items/route";
import { POST as setItemStatus } from "@/app/api/events/[id]/items/[itemId]/status/route";
import { POST as upload } from "@/app/api/events/[id]/files/route";
import { PUT as setItemFiles } from "@/app/api/events/[id]/items/[itemId]/files/route";
import { POST as createDevice } from "@/app/api/devices/route";
import { PUT as assignDevices } from "@/app/api/events/[id]/devices/route";
import { GET as relayPoll } from "@/app/api/devices/relay/route";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

/** New material must reach assigned presentation computers right away, not at their 5-minute sync. */
let db: Db;
let cookie: string;
let eventId: string;
let token: string;

const poll = async () =>
  (await call(relayPoll, { headers: { authorization: `Bearer ${token}` }, url: "http://localhost:3000/api/devices/relay?wait=0" })).data
    .messages as { kind: string; task?: string; eventId?: string }[];

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db)).cookie;
  const admin = (await createUserAndLogin(db, "admin")).cookie;
  eventId = (await call(createEvent, { body: { title: "Gala", startsAt: "2026-12-01T09:00:00Z", endsAt: "2026-12-01T17:00:00Z" }, cookie })).data.event.id;
  const dev = (await call(createDevice, { body: { name: "Stage PC" }, cookie: admin })).data;
  token = dev.token;
  await call(assignDevices, { method: "PUT", body: { deviceIds: [dev.device.id] }, params: { id: eventId }, cookie });
});

describe("receivers are told to sync when the event changes", () => {
  it("on assignment, upload, item file assignment, new items and event edits", async () => {
    expect(await poll()).toEqual([{ id: expect.any(String), kind: "task", task: "sync", eventId }]); // assignment

    const file = (
      await call(upload, { raw: SAMPLES.pdf(), params: { id: eventId }, cookie, url: "http://localhost:3000/x?filename=late.pdf" })
    ).data.file;
    expect(await poll()).toEqual([expect.objectContaining({ task: "sync", eventId })]);

    const item = (
      await call(createItem, { body: { title: "Keynote", plannedStart: "2026-12-01T10:00:00Z", durationMinutes: 30 }, params: { id: eventId }, cookie })
    ).data.item;
    expect(await poll()).toEqual([expect.objectContaining({ task: "sync" })]);

    await call(setItemFiles, { method: "PUT", body: { fileIds: [file.id] }, params: { id: eventId, itemId: item.id }, cookie });
    expect(await poll()).toEqual([expect.objectContaining({ task: "sync" })]);

    await call(patchEvent, { method: "PATCH", body: { venue: "Hall B", version: 1 }, params: { id: eventId }, cookie });
    expect(await poll()).toEqual([expect.objectContaining({ task: "sync" })]);

    // Several changes before the computer collects them = one sync request.
    await call(upload, { raw: SAMPLES.png(), params: { id: eventId }, cookie, url: "http://localhost:3000/x?filename=a.png" });
    await call(upload, { raw: SAMPLES.mp4(), params: { id: eventId }, cookie, url: "http://localhost:3000/x?filename=b.mp4" });
    expect(await poll()).toHaveLength(1);
  });

  it("not on live status changes (they do not change the files or program)", async () => {
    const item = (
      await call(createItem, { body: { title: "Keynote", plannedStart: "2026-12-01T10:00:00Z", durationMinutes: 30 }, params: { id: eventId }, cookie })
    ).data.item;
    await poll();
    await call(setItemStatus, { body: { status: "in_progress" }, params: { id: eventId, itemId: item.id }, cookie });
    expect(await poll()).toEqual([]);
  });
});
