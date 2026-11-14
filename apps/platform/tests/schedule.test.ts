import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getWorkspace } from "@/app/api/events/[id]/route";
import { POST as setEventStatus } from "@/app/api/events/[id]/status/route";
import { GET as listItems, POST as createItem } from "@/app/api/events/[id]/items/route";
import { PUT as reorder } from "@/app/api/events/[id]/items/order/route";
import { DELETE as deleteItem, PATCH as patchItem } from "@/app/api/events/[id]/items/[itemId]/route";
import { POST as setItemStatus } from "@/app/api/events/[id]/items/[itemId]/status/route";
import { call, createUserAndLogin, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let eventId: string;

const at = (hhmm: string) => `2026-12-01T${hhmm}:00.000Z`;

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db)).cookie;
  const res = await call(createEvent, {
    body: { title: "Gala", startsAt: at("09:00"), endsAt: at("17:00") },
    cookie,
  });
  eventId = res.data.event.id;
});

async function addItem(title: string, start: string, durationMinutes = 30) {
  const res = await call(createItem, {
    body: { title, plannedStart: at(start), durationMinutes },
    params: { id: eventId },
    cookie,
  });
  expect(res.status).toBe(201);
  return res.data.item;
}

const titles = async () =>
  (await call(listItems, { params: { id: eventId }, cookie })).data.items.map((i: { title: string }) => i.title);

const status = (itemId: string, s: string, extra: Record<string, unknown> = {}) =>
  call(setItemStatus, { body: { status: s, ...extra }, params: { id: eventId, itemId }, cookie });

describe("schedule management", () => {
  it("inserts items chronologically regardless of creation order", async () => {
    await addItem("Keynote", "10:00");
    await addItem("Welcome", "09:00");
    await addItem("Lunch", "12:00");
    await addItem("Panel", "11:00");
    expect(await titles()).toEqual(["Welcome", "Keynote", "Panel", "Lunch"]);
  });

  it("validates item input", async () => {
    const res = await call(createItem, {
      body: { title: "", plannedStart: "x", durationMinutes: -5 },
      params: { id: eventId },
      cookie,
    });
    expect(res.status).toBe(400);
    expect(res.data.error.details.length).toBeGreaterThanOrEqual(3);
  });

  it("reorders items and rejects incomplete orderings", async () => {
    const a = await addItem("A", "09:00");
    const b = await addItem("B", "10:00");
    const c = await addItem("C", "11:00");
    const ok = await call(reorder, { method: "PUT", body: { itemIds: [c.id, a.id, b.id] }, params: { id: eventId }, cookie });
    expect(ok.status).toBe(200);
    expect(await titles()).toEqual(["C", "A", "B"]);

    const partial = await call(reorder, { method: "PUT", body: { itemIds: [a.id, b.id] }, params: { id: eventId }, cookie });
    expect(partial.status).toBe(422);
    const dup = await call(reorder, { method: "PUT", body: { itemIds: [a.id, a.id, b.id] }, params: { id: eventId }, cookie });
    expect(dup.status).toBe(422);
  });

  it("updates items with version checks and deletes them", async () => {
    const a = await addItem("A", "09:00");
    const b = await addItem("B", "10:00");
    const upd = await call(patchItem, {
      method: "PATCH",
      body: { title: "Opening", durationMinutes: 45, remarks: "Play intro video", version: 1 },
      params: { id: eventId, itemId: a.id },
      cookie,
    });
    expect(upd.status).toBe(200);
    expect(upd.data.item).toMatchObject({ title: "Opening", durationMinutes: 45, remarks: "Play intro video", version: 2 });

    const stale = await call(patchItem, {
      method: "PATCH",
      body: { title: "X", version: 1 },
      params: { id: eventId, itemId: a.id },
      cookie,
    });
    expect(stale.status).toBe(409);

    const badTimes = await call(patchItem, {
      method: "PATCH",
      body: { actualStart: at("10:00"), actualEnd: at("09:00"), version: 2 },
      params: { id: eventId, itemId: a.id },
      cookie,
    });
    expect(badTimes.status).toBe(422);

    expect((await call(deleteItem, { method: "DELETE", params: { id: eventId, itemId: a.id }, cookie })).status).toBe(204);
    const items = (await call(listItems, { params: { id: eventId }, cookie })).data.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: b.id, displayOrder: 0 });
  });

  it("does not allow touching items through another event", async () => {
    const a = await addItem("A", "09:00");
    const other = await call(createEvent, {
      body: { title: "Other", startsAt: at("09:00"), endsAt: at("10:00") },
      cookie,
    });
    const res = await call(patchItem, {
      method: "PATCH",
      body: { title: "Hijack", version: 1 },
      params: { id: other.data.event.id, itemId: a.id },
      cookie,
    });
    expect(res.status).toBe(404);
  });
});

describe("live execution", () => {
  it("advances through the program, auto-completing the previous item", async () => {
    const a = await addItem("Welcome", "09:00", 15);
    const b = await addItem("Keynote", "09:15", 45);

    const startA = await status(a.id, "in_progress");
    expect(startA.status).toBe(200);
    expect(startA.data.item.actualStart).toBeTruthy();

    const startB = await status(b.id, "in_progress");
    expect(startB.data.autoCompleted).toEqual([a.id]);

    const ws = await call(getWorkspace, { params: { id: eventId }, cookie });
    const [ia, ib] = ws.data.items;
    expect(ia).toMatchObject({ status: "completed" });
    expect(ia.actualEnd).toBeTruthy();
    expect(ib.status).toBe("in_progress");
    expect(ws.data.timeline.currentItemId).toBe(b.id);
    expect(ws.data.timeline.completedCount).toBe(1);

    const done = await status(b.id, "completed");
    expect(done.data.item.actualEnd).toBeTruthy();
  });

  it("can start an item without completing the running one", async () => {
    const a = await addItem("A", "09:00");
    const b = await addItem("B", "09:30");
    await status(a.id, "in_progress");
    const res = await status(b.id, "in_progress", { completePrevious: false });
    expect(res.data.autoCompleted).toEqual([]);
    const items = (await call(listItems, { params: { id: eventId }, cookie })).data.items;
    expect(items.map((i: { status: string }) => i.status)).toEqual(["in_progress", "in_progress"]);
  });

  it("rejects invalid transitions and supports undo", async () => {
    const a = await addItem("A", "09:00");
    expect((await status(a.id, "completed")).status).toBe(422);
    await status(a.id, "in_progress");
    const undo = await status(a.id, "pending");
    expect(undo.data.item).toMatchObject({ status: "pending", actualStart: null, actualEnd: null });
    expect((await status(a.id, "skipped")).data.item.status).toBe("skipped");
    expect((await status(a.id, "delayed")).status).toBe(422);
  });

  it("takes a Ready event live when the first item starts", async () => {
    const a = await addItem("A", "09:00");
    for (const s of ["in_preparation", "ready"]) {
      await call(setEventStatus, { body: { status: s }, params: { id: eventId }, cookie });
    }
    await status(a.id, "in_progress");
    const ws = await call(getWorkspace, { params: { id: eventId }, cookie });
    expect(ws.data.event.status).toBe("live");
    expect(ws.data.event.wentLiveAt).toBeTruthy();
  });

  it("returns computed delays in the workspace", async () => {
    // An item planned in the past that has not started is late.
    await call(createItem, {
      body: { title: "Past", plannedStart: "2020-01-01T09:00:00.000Z", durationMinutes: 30 },
      params: { id: eventId },
      cookie,
    });
    const ws = await call(getWorkspace, { params: { id: eventId }, cookie });
    expect(ws.data.timeline.items[0].isLate).toBe(true);
    expect(ws.data.timeline.currentDelayMinutes).toBeGreaterThan(0);
    expect(ws.data.serverTime).toBeTruthy();
  });
});
