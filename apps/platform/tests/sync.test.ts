import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as workspace, PATCH as patchEvent } from "@/app/api/events/[id]/route";
import { POST as setEventStatus } from "@/app/api/events/[id]/status/route";
import { POST as createItem } from "@/app/api/events/[id]/items/route";
import { DELETE as deleteItem, PATCH as patchItem } from "@/app/api/events/[id]/items/[itemId]/route";
import { POST as setItemStatus } from "@/app/api/events/[id]/items/[itemId]/status/route";
import { POST as defaults } from "@/app/api/events/[id]/checklist/defaults/route";
import { POST as sync } from "@/app/api/sync/ops/route";
import { GET as activity } from "@/app/api/events/[id]/activity/route";
import { call, createUserAndLogin, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let other: string;
let eventId: string;
let a: { id: string; version: number };
let b: { id: string; version: number };

// Fixed times in the past (future times are clamped to "now" by design).
const T = (min: number) => new Date(Date.UTC(2026, 10, 1, 10, min)).toISOString();
const op = (o: Record<string, unknown>) => ({ opId: `op-${randomUUID()}`, eventId, ...o });
const send = (ops: unknown[], c = cookie) => call(sync, { body: { ops }, cookie: c });
const ws = async () => (await call(workspace, { params: { id: eventId }, cookie })).data;

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db, "coordinator", "sara@test.local")).cookie;
  other = (await createUserAndLogin(db, "coordinator", "abel@test.local")).cookie;
  eventId = (await call(createEvent, { body: { title: "Gala", startsAt: T(0), endsAt: T(300) }, cookie })).data.event.id;
  a = (await call(createItem, { body: { title: "Opening", plannedStart: T(0), durationMinutes: 15 }, params: { id: eventId }, cookie })).data.item;
  b = (await call(createItem, { body: { title: "Keynote", plannedStart: T(15), durationMinutes: 30 }, params: { id: eventId }, cookie })).data.item;
});

describe("offline sync", () => {
  it("applies ops in the order performed, with the times performed", async () => {
    const res = await send([
      op({ kind: "item.status", itemId: b.id, status: "in_progress", occurredAt: T(17) }),
      op({ kind: "item.status", itemId: a.id, status: "in_progress", occurredAt: T(2) }),
    ]);
    expect(res.status).toBe(200);
    expect(res.data.results.map((r: { status: string }) => r.status)).toEqual(["applied", "applied"]);
    const { items } = await ws();
    expect(items[0]).toMatchObject({ status: "completed", actualStart: T(2), actualEnd: T(17) });
    expect(items[1]).toMatchObject({ status: "in_progress", actualStart: T(17) });
    const log = (await call(activity, { params: { id: eventId }, cookie })).data.activity;
    expect(log.some((l: { details: { offline?: boolean } }) => l.details?.offline)).toBe(true);
  });

  it("is idempotent: re-sending the same ops changes nothing", async () => {
    const ops = [op({ kind: "item.status", itemId: a.id, status: "in_progress", occurredAt: T(1) })];
    await send(ops);
    const again = await send(ops);
    expect(again.data.results[0]).toMatchObject({ status: "duplicate" });
    const twice = await send([ops[0], ops[0]]);
    expect(twice.data.results).toHaveLength(1);
    expect((await ws()).items[0].version).toBe(a.version + 1);
  });

  it("lets the later action win: an older offline change is superseded", async () => {
    // Abel (online) starts and completes Opening at 10:20 and 10:25 …
    await call(setItemStatus, { body: { status: "in_progress" }, params: { id: eventId, itemId: a.id }, cookie: other });
    await call(setItemStatus, { body: { status: "completed" }, params: { id: eventId, itemId: a.id }, cookie: other });
    // … Sara's offline "skip" from 10:05 (in the past) arrives afterwards
    const res = await send([op({ kind: "item.status", itemId: a.id, status: "skipped", occurredAt: new Date(Date.now() - 60_000).toISOString() })]);
    expect(res.data.results[0]).toMatchObject({ status: "superseded", message: expect.stringContaining("changed later") });
    expect((await ws()).items[0].status).toBe("completed");
  });

  it("rejects transitions that are no longer valid and reports why", async () => {
    const res = await send([op({ kind: "item.status", itemId: a.id, status: "completed", occurredAt: T(3) })]);
    expect(res.data.results[0]).toMatchObject({ status: "rejected", message: expect.stringMatching(/Cannot change/) });
  });

  it("does not end items that were started after the offline action", async () => {
    // Abel starts Keynote now (online); Sara's offline start of Opening happened earlier.
    await call(setItemStatus, { body: { status: "in_progress" }, params: { id: eventId, itemId: b.id }, cookie: other });
    await send([op({ kind: "item.status", itemId: a.id, status: "in_progress", occurredAt: new Date(Date.now() - 120_000).toISOString() })]);
    const { items } = await ws();
    expect(items.map((i: { status: string }) => i.status)).toEqual(["in_progress", "in_progress"]);
  });

  it("never loses remarks: concurrent edits are kept side by side", async () => {
    await call(patchItem, { method: "PATCH", body: { remarks: "Mic 2", version: b.version }, params: { id: eventId, itemId: b.id }, cookie });
    // Sara edits offline starting from "Mic 2"; meanwhile Abel changes it online.
    await call(patchItem, { method: "PATCH", body: { remarks: "Mic 2 + lectern light", version: b.version + 1 }, params: { id: eventId, itemId: b.id }, cookie: other });
    const res = await send([op({ kind: "item.remarks", itemId: b.id, baseValue: "Mic 2", value: "Mic 2 battery low", occurredAt: T(20) })]);
    expect(res.data.results[0]).toMatchObject({ status: "merged" });
    const remarks = (await ws()).items[1].remarks;
    expect(remarks).toContain("Mic 2 + lectern light");
    expect(remarks).toContain("Mic 2 battery low");
    expect(remarks).toContain("Offline note by coordinator user");

    // No conflict: a plain update
    const fresh = await send([op({ kind: "item.remarks", itemId: a.id, baseValue: null, value: "Start on time", occurredAt: T(21) })]);
    expect(fresh.data.results[0].status).toBe("applied");
    expect((await ws()).items[0].remarks).toBe("Start on time");

    // with the tablet's time zone the note shows local time
    await call(patchItem, { method: "PATCH", body: { remarks: "Online text", version: (await ws()).items[0].version }, params: { id: eventId, itemId: a.id }, cookie: other });
    const tz = await call(sync, { body: { ops: [op({ kind: "item.remarks", itemId: a.id, baseValue: "Start on time", value: "Tablet text", occurredAt: T(22) })], timeZone: "Africa/Addis_Ababa" }, cookie });
    expect(tz.data.results[0].status).toBe("merged");
    expect((await ws()).items[0].remarks).toContain("Offline note by coordinator user, 1 Nov, 13:22");
  });

  it("merges event remarks and refuses to clear text someone else changed", async () => {
    await call(patchEvent, { method: "PATCH", body: { remarks: "Doors 18:00", version: 1 }, params: { id: eventId }, cookie: other });
    const res = await send([op({ kind: "event.remarks", baseValue: null, value: null, occurredAt: T(5) })]);
    // base null, current "Doors 18:00", incoming null → conflict, nothing cleared
    expect(res.data.results[0]).toMatchObject({ status: "merged", message: expect.stringMatching(/Not cleared/) });
    expect((await ws()).event.remarks).toBe("Doors 18:00");
  });

  it("syncs checklist ticks and event status with last-action-wins", async () => {
    const { checklist } = (await call(defaults, { method: "POST", params: { id: eventId }, cookie })).data;
    const c = checklist[0];
    const res = await send([
      op({ kind: "event.status", status: "in_preparation", occurredAt: T(1) }),
      op({ kind: "checklist.done", checklistItemId: c.id, done: true, occurredAt: T(2) }),
    ]);
    expect(res.data.results.map((r: { status: string }) => r.status)).toEqual(["applied", "applied"]);
    const w = await ws();
    expect(w.event.status).toBe("in_preparation");
    expect(w.checklist.find((x: { id: string }) => x.id === c.id)).toMatchObject({ done: true, doneAt: T(2) });
    // an older untick is superseded by the newer tick
    const stale = await send([op({ kind: "checklist.done", checklistItemId: c.id, done: false, occurredAt: T(1) })]);
    expect(stale.data.results[0].status).toBe("superseded");
  });

  it("reports deleted items and archived events instead of failing the batch", async () => {
    await call(deleteItem, { method: "DELETE", params: { id: eventId, itemId: b.id }, cookie: other });
    const res = await send([
      op({ kind: "item.status", itemId: b.id, status: "in_progress", occurredAt: T(1) }),
      op({ kind: "item.status", itemId: a.id, status: "in_progress", occurredAt: T(2) }),
    ]);
    expect(res.data.results[0]).toMatchObject({ status: "rejected", message: expect.stringMatching(/deleted/) });
    expect(res.data.results[1].status).toBe("applied");

    for (const s of ["in_preparation", "ready", "live", "completed", "archived"]) {
      await call(setEventStatus, { body: { status: s }, params: { id: eventId }, cookie: other });
    }
    const archived = await send([op({ kind: "item.remarks", itemId: a.id, baseValue: null, value: "late note", occurredAt: T(30) })]);
    expect(archived.data.results[0]).toMatchObject({ status: "rejected", message: expect.stringMatching(/read-only/) });
  });

  it("clamps a tablet clock that runs in the future", async () => {
    const future = new Date(Date.now() + 3 * 3600_000).toISOString();
    await send([op({ kind: "item.status", itemId: a.id, status: "in_progress", occurredAt: future })]);
    const start = Date.parse((await ws()).items[0].actualStart);
    expect(start).toBeLessThanOrEqual(Date.now());
  });

  it("requires a session and validates ops (the tablet keeps them until it can sync)", async () => {
    const ops = [op({ kind: "item.status", itemId: a.id, status: "in_progress", occurredAt: T(1) })];
    expect((await call(sync, { body: { ops } })).status).toBe(401);
    expect((await send([{ ...ops[0], status: "flying" }])).status).toBe(400);
    expect((await ws()).items[0].status).toBe("pending");
  });
});

describe("running the program", () => {
  it("is for coordinators: an administrator cannot start, complete, delay or skip items", async () => {
    const admin = (await createUserAndLogin(db, "admin")).cookie;
    const direct = await call(setItemStatus, { body: { status: "in_progress" }, params: { id: eventId, itemId: a.id }, cookie: admin });
    expect(direct.status).toBe(403);
    expect(direct.data.error.message).toMatch(/Only coordinators/);

    const res = await send([op({ kind: "item.status", itemId: a.id, status: "skipped", occurredAt: T(5) })], admin);
    expect(res.data.results[0]).toMatchObject({ status: "rejected" });
    expect((await ws()).items.find((i: { id: string }) => i.id === a.id).status).toBe("pending");

    // the coordinator can
    expect((await call(setItemStatus, { body: { status: "in_progress" }, params: { id: eventId, itemId: a.id }, cookie })).status).toBe(200);
  });
});
