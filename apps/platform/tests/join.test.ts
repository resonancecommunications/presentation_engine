import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { DELETE as closeJoin, GET as joinStatus, POST as openJoin } from "@/app/api/events/[id]/join/route";
import { GET as joinable } from "@/app/api/join/events/route";
import { POST as join } from "@/app/api/join/route";
import { GET as manifest } from "@/app/api/events/[id]/manifest/route";
import { GET as eventDevices } from "@/app/api/events/[id]/devices/route";
import { GET as myEvents } from "@/app/api/devices/me/events/route";
import { PATCH as patchDevice } from "@/app/api/devices/[id]/route";
import { POST as setStatus } from "@/app/api/events/[id]/status/route";
import { DELETE as removeFromEvent } from "@/app/api/events/[id]/devices/[deviceId]/route";
import { POST as addDevices, PUT as assignDevices } from "@/app/api/events/[id]/devices/route";
import { POST as leave } from "@/app/api/devices/me/leave/route";
import { GET as relayPoll } from "@/app/api/devices/relay/route";
import { GET as activity } from "@/app/api/events/[id]/activity/route";
import { clearAllRateLimits } from "@/server/auth/rateLimit";
import { call, createUserAndLogin, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let admin: string;

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db)).cookie;
  admin = (await createUserAndLogin(db, "admin")).cookie;
});

const soon = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

async function event(title: string, startDay = 1) {
  return (await call(createEvent, { body: { title, venue: "Hall A", startsAt: soon(startDay), endsAt: soon(startDay + 0.3) }, cookie })).data.event.id as string;
}
async function open(id: string) {
  return (await call(openJoin, { method: "POST", params: { id }, cookie: admin })).data.join as { open: boolean; pin: string };
}
const joinWith = (body: Record<string, unknown>, ip = "10.0.0.5") => call(join, { body, headers: { "x-forwarded-for": ip } });
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe("event join PIN", () => {
  it("only administrators open, renew and close joining, and only they see the PIN", async () => {
    const id = await event("Gala");
    expect((await call(joinStatus, { params: { id }, cookie })).data.join).toMatchObject({ open: false });
    expect((await call(openJoin, { method: "POST", params: { id }, cookie })).status).toBe(403);

    const opened = await open(id);
    expect(opened.open).toBe(true);
    expect(opened.pin).toMatch(/^\d{6}$/);
    expect(await open(id)).toMatchObject({ pin: opened.pin }); // opening again keeps the PIN

    const asCoordinator = (await call(joinStatus, { params: { id }, cookie })).data.join;
    expect(asCoordinator.open).toBe(true);
    expect(asCoordinator).not.toHaveProperty("pin");
    expect((await call(joinStatus, { params: { id }, cookie: admin })).data.join.pin).toBe(opened.pin);

    const renewed = (await call(openJoin, { body: { renew: true }, params: { id }, cookie: admin })).data.join;
    expect(renewed.pin).not.toBe(opened.pin);

    expect((await call(closeJoin, { method: "DELETE", params: { id }, cookie })).status).toBe(403);
    expect((await call(closeJoin, { method: "DELETE", params: { id }, cookie: admin })).data.join).toMatchObject({ open: false });
  });

  it("lists only events open for joining, with no PIN or details", async () => {
    const a = await event("Gala", 1);
    await event("Board meeting", 2);
    const c = await event("Launch", 3);
    await open(a);
    await open(c);
    await call(closeJoin, { method: "DELETE", params: { id: c }, cookie: admin });
    const res = await call(joinable);
    expect(res.data.events).toEqual([{ id: a, title: "Gala", startsAt: expect.any(String), venue: "Hall A" }]);
    expect(JSON.stringify(res.data)).not.toMatch(/pin/i);

    // completed events are no longer joinable
    for (const status of ["in_preparation", "ready", "live", "completed"]) await call(setStatus, { body: { status }, params: { id: a }, cookie });
    expect((await call(joinable)).data.events).toEqual([]);
  });
});

describe("joining from the desktop app", () => {
  it("registers the computer with the right PIN and assigns it to the event", async () => {
    const id = await event("Gala");
    const { pin } = await open(id);

    const wrong = await joinWith({ eventId: id, pin: pin === "000000" ? "111111" : "000000", computerName: "Stage MacBook" });
    expect(wrong.status).toBe(401);
    expect(wrong.data.error.message).toBe("Wrong PIN");

    const ok = await joinWith({ eventId: id, pin, computerName: "Stage MacBook" });
    expect(ok.status).toBe(200);
    expect(ok.data.device.name).toBe("Stage MacBook");
    expect(ok.data.token).toMatch(/^rdev_/);
    expect(ok.data.event).toMatchObject({ id, title: "Gala" });

    // it is now an assigned device: it sees the event and its manifest
    const token = ok.data.token as string;
    expect((await call(myEvents, { headers: bearer(token) })).data.events.map((e: { id: string }) => e.id)).toEqual([id]);
    expect((await call(manifest, { params: { id }, headers: bearer(token) })).status).toBe(200);
    expect((await call(eventDevices, { params: { id }, cookie })).data.devices.map((d: { name: string }) => d.name)).toEqual(["Stage MacBook"]);
  });

  it("rejoining with the same token keeps the device and leaves the previous event", async () => {
    const a = await event("Day one", 1);
    const b = await event("Day two", 2);
    const first = (await joinWith({ eventId: a, pin: (await open(a)).pin, computerName: "Stage MacBook" })).data;
    const second = (await joinWith({ eventId: b, pin: (await open(b)).pin, computerName: "Renamed", deviceToken: first.token })).data;
    expect(second.device).toEqual(first.device);
    expect(second.token).toBeNull(); // the computer keeps its token
    expect((await call(myEvents, { headers: bearer(first.token) })).data.events.map((e: { id: string }) => e.id)).toEqual([b]);
    expect((await call(eventDevices, { params: { id: a }, cookie })).data.devices).toEqual([]);

    // a revoked computer gets a new device when it joins again
    await call(patchDevice, { method: "PATCH", body: { revoked: true }, params: { id: first.device.id }, cookie: admin });
    const third = (await joinWith({ eventId: b, pin: (await call(joinStatus, { params: { id: b }, cookie: admin })).data.join.pin, computerName: "Stage MacBook", deviceToken: first.token })).data;
    expect(third.device.id).not.toBe(first.device.id);
    expect(third.token).toMatch(/^rdev_/);
  });

  it("revoking a computer gives its events a new PIN, so it rejoins only with the new one", async () => {
    const a = await event("Gala", 1);
    const b = await event("Other", 2);
    const { pin } = await open(a);
    const otherPin = (await open(b)).pin;
    const first = (await joinWith({ eventId: a, pin, computerName: "Stage MacBook" })).data;

    expect((await call(patchDevice, { method: "PATCH", body: { revoked: true }, params: { id: first.device.id }, cookie: admin })).status).toBe(200);
    expect((await call(myEvents, { headers: bearer(first.token) })).status).toBe(401);

    const now = (await call(joinStatus, { params: { id: a }, cookie: admin })).data.join;
    expect(now.open).toBe(true); // still listed on the network
    expect(now.pin).not.toBe(pin);
    expect((await call(joinStatus, { params: { id: b }, cookie: admin })).data.join.pin).toBe(otherPin); // events it was not in keep theirs

    expect((await joinWith({ eventId: a, pin, computerName: "Stage MacBook", deviceToken: first.token })).status).toBe(401);
    const again = await joinWith({ eventId: a, pin: now.pin, computerName: "Stage MacBook", deviceToken: first.token });
    expect(again.status).toBe(200);
    expect(again.data.device.id).not.toBe(first.device.id);
  });

  it("staff remove a computer from the event, or it leaves from the desktop app", async () => {
    const id = await event("Gala");
    const { pin } = await open(id);
    const a = (await joinWith({ eventId: id, pin, computerName: "Stage MacBook" })).data;
    const b = (await joinWith({ eventId: id, pin, computerName: "Backup PC" }, "10.0.0.6")).data;
    const poll = (t: string) => call(relayPoll, { headers: bearer(t), url: "http://localhost:3000/api/devices/relay?wait=0" });
    await poll(a.token); // connected to the relay

    // removed by a coordinator: it is told to sync right away and loses access to the event
    const res = await call(removeFromEvent, { method: "DELETE", params: { id, deviceId: a.device.id }, cookie });
    expect(res.data.devices.map((d: { name: string }) => d.name)).toEqual(["Backup PC"]);
    expect((await poll(a.token)).data.messages).toEqual([expect.objectContaining({ kind: "task", task: "sync", eventId: id })]);
    expect((await call(myEvents, { headers: bearer(a.token) })).data.events).toEqual([]);
    expect((await call(manifest, { params: { id }, headers: bearer(a.token) })).status).toBe(403);
    expect((await call(removeFromEvent, { method: "DELETE", params: { id, deviceId: a.device.id }, cookie })).status).toBe(404);

    // the other leaves from the desktop app; it stays registered and can join again
    expect((await call(leave, { body: { eventId: id }, headers: bearer(b.token) })).data).toEqual({ left: true });
    expect((await call(eventDevices, { params: { id }, cookie })).data.devices).toEqual([]);
    expect((await joinWith({ eventId: id, pin, computerName: "Backup PC", deviceToken: b.token }, "10.0.0.6")).data.device.id).toBe(b.device.id);

    const log = (await call(activity, { params: { id }, cookie })).data.activity.map((x: { action: string; details: Record<string, unknown> }) => [x.action, x.details?.device]);
    expect(log).toEqual(expect.arrayContaining([["device.removed", "Stage MacBook"], ["device.left", "Backup PC"]]));

    // taking a computer off with the assignment editor also tells it
    await call(assignDevices, { method: "PUT", body: { deviceIds: [a.device.id, b.device.id] }, params: { id }, cookie });
    await poll(a.token);
    await call(assignDevices, { method: "PUT", body: { deviceIds: [b.device.id] }, params: { id }, cookie });
    expect((await poll(a.token)).data.messages).toEqual([expect.objectContaining({ kind: "task", task: "sync", eventId: id })]);
  });

  it("assigns and removes computers even when a revoked one is still on the event", async () => {
    const id = await event("Gala");
    const { pin } = await open(id);
    const a = (await joinWith({ eventId: id, pin, computerName: "Stage MacBook" })).data;
    const old = (await joinWith({ eventId: id, pin, computerName: "Old laptop" }, "10.0.0.7")).data;
    await call(patchDevice, { method: "PATCH", body: { revoked: true }, params: { id: old.device.id }, cookie: admin });

    // saving the full list with the revoked computer still on it used to be refused
    expect((await call(assignDevices, { method: "PUT", body: { deviceIds: [old.device.id] }, params: { id }, cookie })).status).toBe(200);
    const names = async () => (await call(eventDevices, { params: { id }, cookie })).data.devices.map((d: { name: string }) => d.name);
    expect(await names()).toEqual(["Old laptop"]);

    // add-only assignment (the workspace's "Assign" button)
    expect((await call(addDevices, { body: { deviceIds: [a.device.id] }, params: { id }, cookie })).status).toBe(200);
    expect(await names()).toEqual(["Old laptop", "Stage MacBook"]);
    expect((await call(addDevices, { body: { deviceIds: [a.device.id] }, params: { id }, cookie })).status).toBe(200); // already on it: no change
    expect((await call(addDevices, { body: { deviceIds: [old.device.id] }, params: { id }, cookie })).status).toBe(200); // already on it, revoked: fine
    const another = await event("Another", 4);
    expect((await call(addDevices, { body: { deviceIds: [old.device.id] }, params: { id: another }, cookie })).status).toBe(422); // a revoked one cannot be added

    // the revoked computer is removed with the card's button
    await call(removeFromEvent, { method: "DELETE", params: { id, deviceId: old.device.id }, cookie });
    expect(await names()).toEqual(["Stage MacBook"]);
  });

  it("limits tries per address and closes joining after too many wrong PINs", async () => {
    const id = await event("Gala");
    const { pin } = await open(id);
    const bad = pin === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect((await joinWith({ eventId: id, pin: bad, computerName: "x" })).status).toBe(401);
    expect((await joinWith({ eventId: id, pin, computerName: "x" })).status).toBe(429);

    // many addresses: the event closes joining after 20 wrong PINs, even the right one stops working
    for (let i = 0; i < 15; i++) await joinWith({ eventId: id, pin: bad, computerName: "x" }, `10.0.1.${i}`);
    const locked = await joinWith({ eventId: id, pin, computerName: "x" }, "10.0.2.1");
    expect(locked.status).toBe(403);
    expect(locked.data.error.message).toMatch(/new PIN/);
    expect((await call(joinable)).data.events).toEqual([]);
    expect((await call(joinStatus, { params: { id }, cookie: admin })).data.join).toMatchObject({ open: false, closedReason: "too_many_attempts" });

    // a new PIN reopens it
    clearAllRateLimits();
    const renewed = (await call(openJoin, { body: { renew: true }, params: { id }, cookie: admin })).data.join;
    expect((await joinWith({ eventId: id, pin: renewed.pin, computerName: "x" })).status).toBe(200);
  });

  it("refuses events that are not open and validates the PIN format", async () => {
    const id = await event("Gala");
    expect((await joinWith({ eventId: id, pin: "123456", computerName: "x" })).status).toBe(403);
    expect((await joinWith({ eventId: "00000000-0000-4000-8000-000000000001", pin: "123456", computerName: "x" })).status).toBe(404);
    expect((await joinWith({ eventId: id, pin: "12ab", computerName: "x" })).status).toBe(400);
  });
});
