import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { GET as listEvents, POST as createEvent } from "@/app/api/events/route";
import { DELETE as deleteEvent, GET as getEvent, PATCH as patchEvent } from "@/app/api/events/[id]/route";
import { POST as setStatus } from "@/app/api/events/[id]/status/route";
import { GET as activity } from "@/app/api/events/[id]/activity/route";
import { call, createUserAndLogin, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let userId: string;

beforeEach(async () => {
  db = await setupTestDb();
  const s = await createUserAndLogin(db);
  cookie = s.cookie;
  userId = s.user.id;
});

const sample = {
  title: "Annual Leadership Summit",
  description: "Full-day program",
  venue: "Main Hall",
  startsAt: "2026-12-01T09:00:00.000Z",
  endsAt: "2026-12-01T17:00:00.000Z",
};

async function newEvent(overrides: Record<string, unknown> = {}) {
  const res = await call(createEvent, { body: { ...sample, ...overrides }, cookie });
  expect(res.status).toBe(201);
  return res.data.event;
}

describe("events", () => {
  it("creates an event with defaults", async () => {
    const e = await newEvent();
    expect(e).toMatchObject({
      title: sample.title,
      venue: "Main Hall",
      status: "draft",
      coordinatorId: userId,
      coordinatorName: "coordinator user",
      version: 1,
    });
  });

  it("validates input", async () => {
    const bad = await call(createEvent, {
      body: { ...sample, title: "  ", endsAt: "2026-11-30T00:00:00Z" },
      cookie,
    });
    expect(bad.status).toBe(400);
    const paths = bad.data.error.details.map((d: { path: string }) => d.path);
    expect(paths).toContain("title");

    const badTimes = await call(createEvent, { body: { ...sample, endsAt: "2026-11-30T00:00:00Z" }, cookie });
    expect(badTimes.status).toBe(400);
    expect(badTimes.data.error.details[0].path).toBe("endsAt");

    expect((await call(createEvent, { body: { ...sample, startsAt: "tomorrow" }, cookie })).status).toBe(400);
  });

  it("lists events chronologically and hides archived ones by default", async () => {
    const later = await newEvent({ title: "Later", startsAt: "2027-01-01T09:00:00Z", endsAt: "2027-01-01T10:00:00Z" });
    await newEvent({ title: "Earlier" });
    const res = await call(listEvents, { cookie, url: "http://localhost:3000/api/events" });
    expect(res.data.events.map((e: { title: string }) => e.title)).toEqual(["Earlier", "Later"]);
    expect(res.data.events[0].itemCount).toBe(0);

    for (const s of ["in_preparation", "ready", "live", "completed", "archived"]) {
      expect((await call(setStatus, { body: { status: s }, params: { id: later.id }, cookie })).status).toBe(200);
    }
    const visible = await call(listEvents, { cookie, url: "http://localhost:3000/api/events" });
    expect(visible.data.events).toHaveLength(1);
    const all = await call(listEvents, { cookie, url: "http://localhost:3000/api/events?includeArchived=true" });
    expect(all.data.events).toHaveLength(2);
    const archived = await call(listEvents, { cookie, url: "http://localhost:3000/api/events?status=archived" });
    expect(archived.data.events.map((e: { title: string }) => e.title)).toEqual(["Later"]);
  });

  it("updates with optimistic concurrency", async () => {
    const e = await newEvent();
    const ok = await call(patchEvent, {
      method: "PATCH",
      body: { venue: "Hall B", remarks: "Check mic batteries", version: 1 },
      params: { id: e.id },
      cookie,
    });
    expect(ok.status).toBe(200);
    expect(ok.data.event).toMatchObject({ venue: "Hall B", remarks: "Check mic batteries", version: 2 });

    const stale = await call(patchEvent, {
      method: "PATCH",
      body: { venue: "Hall C", version: 1 },
      params: { id: e.id },
      cookie,
    });
    expect(stale.status).toBe(409);
    expect(stale.data.error.details.current.venue).toBe("Hall B");

    // clearing an optional field
    const cleared = await call(patchEvent, {
      method: "PATCH",
      body: { venue: "", version: 2 },
      params: { id: e.id },
      cookie,
    });
    expect(cleared.data.event.venue).toBeNull();

    // end before start against stored start
    const badEnd = await call(patchEvent, {
      method: "PATCH",
      body: { endsAt: "2026-11-01T00:00:00Z", version: 3 },
      params: { id: e.id },
      cookie,
    });
    expect(badEnd.status).toBe(422);
  });

  it("enforces status transitions and stamps live/completed times", async () => {
    const e = await newEvent();
    const skip = await call(setStatus, { body: { status: "live" }, params: { id: e.id }, cookie });
    expect(skip.status).toBe(422);

    for (const s of ["in_preparation", "ready", "live"]) {
      await call(setStatus, { body: { status: s }, params: { id: e.id }, cookie });
    }
    const live = await call(getEvent, { params: { id: e.id }, cookie });
    expect(live.data.event.status).toBe("live");
    expect(live.data.event.wentLiveAt).toBeTruthy();

    const done = await call(setStatus, { body: { status: "completed" }, params: { id: e.id }, cookie });
    expect(done.data.event.completedAt).toBeTruthy();
    expect((await call(setStatus, { body: { status: "bogus" }, params: { id: e.id }, cookie })).status).toBe(400);
  });

  it("makes archived events read-only", async () => {
    const e = await newEvent();
    for (const s of ["in_preparation", "ready", "live", "completed", "archived"]) {
      await call(setStatus, { body: { status: s }, params: { id: e.id }, cookie });
    }
    const res = await call(patchEvent, {
      method: "PATCH",
      body: { title: "New", version: 6 },
      params: { id: e.id },
      cookie,
    });
    expect(res.status).toBe(422);
  });

  it("deletes only draft events", async () => {
    const draft = await newEvent();
    const prepared = await newEvent();
    await call(setStatus, { body: { status: "in_preparation" }, params: { id: prepared.id }, cookie });

    expect((await call(deleteEvent, { method: "DELETE", params: { id: prepared.id }, cookie })).status).toBe(422);
    expect((await call(deleteEvent, { method: "DELETE", params: { id: draft.id }, cookie })).status).toBe(204);
    expect((await call(getEvent, { params: { id: draft.id }, cookie })).status).toBe(404);
  });

  it("returns 404 / 400 for unknown or malformed ids", async () => {
    expect((await call(getEvent, { params: { id: "00000000-0000-4000-8000-000000000000" }, cookie })).status).toBe(404);
    expect((await call(getEvent, { params: { id: "not-a-uuid" }, cookie })).status).toBe(400);
  });

  it("records an activity history", async () => {
    const e = await newEvent();
    await call(setStatus, { body: { status: "in_preparation" }, params: { id: e.id }, cookie });
    const res = await call(activity, { params: { id: e.id }, cookie });
    expect(res.data.activity.map((a: { action: string }) => a.action)).toEqual([
      "event.status_changed",
      "event.created",
    ]);
    expect(res.data.activity[0].userName).toBe("coordinator user");
  });
});
