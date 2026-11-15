import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as workspace } from "@/app/api/events/[id]/route";
import { POST as setEventStatus } from "@/app/api/events/[id]/status/route";
import { POST as createItem } from "@/app/api/events/[id]/items/route";
import { POST as upload } from "@/app/api/events/[id]/files/route";
import { PUT as setItemFiles } from "@/app/api/events/[id]/items/[itemId]/files/route";
import { GET as checklist, POST as addChecklist } from "@/app/api/events/[id]/checklist/route";
import { POST as defaults } from "@/app/api/events/[id]/checklist/defaults/route";
import { DELETE as delChecklist, PATCH as patchChecklist } from "@/app/api/events/[id]/checklist/[itemId]/route";
import { GET as readiness } from "@/app/api/events/[id]/readiness/route";
import { POST as verify } from "@/app/api/events/[id]/readiness/verify/route";
import { POST as relayCommand } from "@/app/api/events/[id]/devices/[deviceId]/commands/route";
import { POST as liveControl } from "@/app/api/events/[id]/devices/[deviceId]/live-control/route";
import { GET as relayPoll } from "@/app/api/devices/relay/route";
import { POST as relayResult } from "@/app/api/devices/relay/results/route";
import { POST as createDevice } from "@/app/api/devices/route";
import { PUT as assignDevices } from "@/app/api/events/[id]/devices/route";
import { POST as heartbeat } from "@/app/api/devices/heartbeat/route";
import { DELETE as unpairTablet } from "@/app/api/devices/[id]/controllers/[controllerId]/route";
import { GET as listDevices } from "@/app/api/devices/route";
import { POST as syncReport } from "@/app/api/devices/sync-report/route";
import { DEFAULT_CHECKLIST } from "@resonance/shared";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let admin: string;
let eventId: string;

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db)).cookie;
  admin = (await createUserAndLogin(db, "admin")).cookie;
  eventId = (
    await call(createEvent, { body: { title: "Gala", startsAt: "2026-12-01T09:00:00Z", endsAt: "2026-12-01T17:00:00Z" }, cookie })
  ).data.event.id;
});

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

async function device(name = "Stage PC") {
  const { device, token } = (await call(createDevice, { body: { name }, cookie: admin })).data;
  await call(assignDevices, { method: "PUT", body: { deviceIds: [device.id] }, params: { id: eventId }, cookie });
  return { id: device.id as string, token: token as string };
}

async function uploadFile(name: string, bytes: Buffer) {
  return (await call(upload, { raw: bytes, params: { id: eventId }, cookie, url: `http://localhost:3000/x?filename=${encodeURIComponent(name)}` })).data.file;
}

describe("checklist", () => {
  it("adds the starter template once, toggles with attribution, edits and deletes", async () => {
    const first = await call(defaults, { method: "POST", params: { id: eventId }, cookie });
    expect(first.data.added).toBe(DEFAULT_CHECKLIST.length);
    expect((await call(defaults, { method: "POST", params: { id: eventId }, cookie })).data.added).toBe(0);

    const added = await call(addChecklist, { body: { title: "Print run sheets", section: "before" }, params: { id: eventId }, cookie });
    expect(added.status).toBe(201);
    const list = added.data.checklist;
    expect(list.map((i: { section: string }) => i.section).indexOf("during")).toBeGreaterThan(
      list.findLastIndex((i: { section: string }) => i.section === "before") - 1,
    );
    const item = list.find((i: { title: string }) => i.title === "Print run sheets");

    const done = await call(patchChecklist, { method: "PATCH", body: { done: true }, params: { id: eventId, itemId: item.id }, cookie });
    const toggled = done.data.checklist.find((i: { id: string }) => i.id === item.id);
    expect(toggled).toMatchObject({ done: true, doneByName: "coordinator user" });
    expect(toggled.doneAt).toBeTruthy();
    const undone = await call(patchChecklist, { method: "PATCH", body: { done: false, title: "Print 20 run sheets" }, params: { id: eventId, itemId: item.id }, cookie });
    expect(undone.data.checklist.find((i: { id: string }) => i.id === item.id)).toMatchObject({ done: false, doneAt: null, title: "Print 20 run sheets" });

    expect((await call(delChecklist, { method: "DELETE", params: { id: eventId, itemId: item.id }, cookie })).status).toBe(200);
    expect((await call(checklist, { params: { id: eventId }, cookie })).data.checklist).toHaveLength(DEFAULT_CHECKLIST.length);
    const ws = await call(workspace, { params: { id: eventId }, cookie });
    expect(ws.data.checklist).toHaveLength(DEFAULT_CHECKLIST.length);
  });

  it("validates and protects archived events", async () => {
    expect((await call(addChecklist, { body: { title: "" }, params: { id: eventId }, cookie })).status).toBe(400);
    for (const s of ["in_preparation", "ready", "live", "completed", "archived"]) {
      await call(setEventStatus, { body: { status: s }, params: { id: eventId }, cookie });
    }
    expect((await call(addChecklist, { body: { title: "x" }, params: { id: eventId }, cookie })).status).toBe(422);
  });
});

describe("readiness", () => {
  const levels = (r: { checks: { id: string; level: string }[] }) => Object.fromEntries(r.checks.map((c) => [c.id.split(":")[0], c.level]));

  it("is not ready without a presentation computer", async () => {
    const r = (await call(readiness, { params: { id: eventId }, cookie })).data;
    expect(r.ready).toBe(false);
    expect(r.checks.find((c: { id: string }) => c.id === "devices:none").level).toBe("error");
  });

  it("flags offline devices, missing files, unsupported presentations and links", async () => {
    const item = (await call(createItem, { body: { title: "Keynote", plannedStart: "2026-12-01T10:00:00Z", durationMinutes: 30 }, params: { id: eventId }, cookie })).data.item;
    const pdf = await uploadFile("agenda.pdf", SAMPLES.pdf());
    const ppt = await uploadFile("old.ppt", Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]));
    await call(setItemFiles, { method: "PUT", body: { fileIds: [pdf.id, ppt.id] }, params: { id: eventId, itemId: item.id }, cookie });
    await device();

    const r = (await call(readiness, { params: { id: eventId }, cookie })).data;
    expect(r.ready).toBe(false);
    const byId = Object.fromEntries(r.checks.map((c: { id: string; level: string }) => [c.id, c]));
    expect(byId[`unsupported:${ppt.id}`].level).toBe("error");
    expect(Object.values(byId).some((c) => (c as { title: string }).title.includes("is not connected"))).toBe(true);
    expect(Object.values(byId).filter((c) => (c as { title: string }).title.includes("is missing"))).toHaveLength(2);
    expect(r.checks[0].level).toBe("error"); // errors first
  });

  it("is ready when the device is online, has every file, a writable disk, a running viewer and an external display", async () => {
    const item = (await call(createItem, { body: { title: "Keynote", plannedStart: "2026-12-01T10:00:00Z", durationMinutes: 30 }, params: { id: eventId }, cookie })).data.item;
    const pdf = await uploadFile("agenda.pdf", SAMPLES.pdf());
    await call(setItemFiles, { method: "PUT", body: { fileIds: [pdf.id] }, params: { id: eventId, itemId: item.id }, cookie });
    const dev = await device();
    const hb = (status: Record<string, unknown>) =>
      call(heartbeat, { body: { appVersion: "0.3.0", controlUrls: [], status }, headers: bearer(dev.token) });
    const good = {
      storage: { dataDir: "/Users/x/Resonance", writable: true, freeBytes: 50 * 1024 ** 3, totalBytes: 500 * 1024 ** 3 },
      display: { connected: true, needsInteraction: false, screens: [{ label: "Built-in", primary: true, presentation: false }, { label: "Projector", primary: false, presentation: true }] },
    };
    await hb(good);
    await call(syncReport, { body: { eventId, revision: "r", files: [{ fileId: pdf.id, version: 1, status: "synced" }] }, headers: bearer(dev.token) });

    let r = (await call(readiness, { params: { id: eventId }, cookie })).data;
    expect(r.counts.error).toBe(0);
    expect(r.ready).toBe(true);
    expect(levels(r)).toMatchObject({ online: "ok", storage: "ok", viewer: "ok", screen: "ok", files: "ok" });

    // Problems the receiver reports
    await hb({ ...good, storage: { ...good.storage, writable: false }, display: { connected: false, needsInteraction: false, screens: null } });
    r = (await call(readiness, { params: { id: eventId }, cookie })).data;
    expect(r.ready).toBe(false);
    expect(levels(r)).toMatchObject({ storage: "error", viewer: "error" });

    await hb({ ...good, display: { connected: true, needsInteraction: true, screens: [{ label: "Built-in", primary: true, presentation: true }] } });
    r = (await call(readiness, { params: { id: eventId }, cookie })).data;
    expect(levels(r)).toMatchObject({ viewer: "warning", screen: "warning" });
    expect(r.ready).toBe(true);

    // a corrupted copy is an error for a required file
    await call(syncReport, { body: { eventId, revision: "r", files: [{ fileId: pdf.id, version: 1, status: "corrupted", error: "checksum mismatch" }] }, headers: bearer(dev.token) });
    r = (await call(readiness, { params: { id: eventId }, cookie })).data;
    expect(r.checks.find((c: { id: string }) => c.id === `file:${dev.id}:${pdf.id}`)).toMatchObject({ level: "error", detail: "checksum mismatch" });
  });

  it("reports insufficient disk space against what is still to download", async () => {
    await uploadFile("v.mp4", SAMPLES.mp4(1, 5000));
    const dev = await device();
    await call(heartbeat, {
      body: { appVersion: "x", controlUrls: [], status: { storage: { dataDir: "/d", writable: true, freeBytes: 100, totalBytes: 1000 } } },
      headers: bearer(dev.token),
    });
    const r = (await call(readiness, { params: { id: eventId }, cookie })).data;
    expect(r.checks.find((c: { id: string }) => c.id === `storage:${dev.id}`)).toMatchObject({ level: "error", title: expect.stringContaining("not enough free disk space") });
  });
});

describe("relay", () => {
  it("delivers a workspace command to the receiver and returns its result", async () => {
    const dev = await device();
    // Assigning the computer queued a sync request; collect it first.
    const first = await call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=0" });
    expect(first.data.messages).toEqual([expect.objectContaining({ kind: "task", task: "sync", eventId })]);
    const poll = call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=5" });
    await new Promise((r) => setTimeout(r, 50));
    const fileId = "00000000-0000-4000-8000-000000000001";
    const sent = call(relayCommand, {
      body: { command: { type: "OPEN_FILE", eventId, fileId } },
      params: { id: eventId, deviceId: dev.id },
      cookie,
    });
    const { data } = await poll;
    expect(data.messages).toEqual([{ id: expect.stringMatching(/^relay-/), kind: "command", command: { type: "OPEN_FILE", eventId, fileId } }]);

    // another device cannot answer it
    const other = await device("Other PC");
    const forged = await call(relayResult, { body: { id: data.messages[0].id, ok: true }, headers: bearer(other.token) });
    expect(forged.data.accepted).toBe(false);

    const res = await call(relayResult, { body: { id: data.messages[0].id, ok: false, error: "File not available locally" }, headers: bearer(dev.token) });
    expect(res.data.accepted).toBe(true);
    expect((await sent).data).toEqual({ ok: false, error: "File not available locally" });
  });

  it("refuses when the receiver is not connected, and never delivers a timed-out command", async () => {
    const dev = await device();
    const res = await call(relayCommand, { body: { command: { type: "NEXT" } }, params: { id: eventId, deviceId: dev.id }, cookie });
    expect(res.status).toBe(409);
    expect(res.data.error.message).toMatch(/venue network/);

    // connected, but no answer: the command is dropped from the queue on timeout
    await call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=0" });
    const { getRelay } = await import("@/server/relay");
    const result = await getRelay().sendCommand(dev.id, { type: "NEXT" }, 50);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/did not respond/) });
    const later = await call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=0" });
    expect(later.data.messages).toEqual([]);
  });

  it("only an administrator unpairs a tablet, relayed to the presentation computer", async () => {
    const dev = await device();
    const ipad = { id: "00000000-0000-4000-8000-0000000000a1", name: "Coordinator iPad", createdAt: "2026-11-15T08:00:00Z", operator: false };
    const operator = { id: "00000000-0000-4000-8000-0000000000a2", name: "Operator console", createdAt: "2026-11-15T08:00:00Z", operator: true };
    await call(heartbeat, { body: { appVersion: "x", controlUrls: [], status: { paired: [ipad, operator] } }, headers: bearer(dev.token) });
    const params = { id: dev.id, controllerId: ipad.id };

    // coordinators cannot; the operator console and unknown tablets cannot be unpaired
    expect((await call(unpairTablet, { method: "DELETE", params, cookie })).status).toBe(403);
    expect((await call(unpairTablet, { method: "DELETE", params: { id: dev.id, controllerId: operator.id }, cookie: admin })).status).toBe(422);
    expect((await call(unpairTablet, { method: "DELETE", params: { id: dev.id, controllerId: "00000000-0000-4000-8000-0000000000ff" }, cookie: admin })).status).toBe(404);
    // the presentation computer must be connected
    expect((await call(unpairTablet, { method: "DELETE", params, cookie: admin })).status).toBe(409);

    await call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=0" });
    const poll = call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=5" });
    await new Promise((r) => setTimeout(r, 50));
    const sent = call(unpairTablet, { method: "DELETE", params, cookie: admin });
    const { data } = await poll;
    expect(data.messages).toEqual([{ id: expect.stringMatching(/^unpair-/), kind: "unpair", controllerId: ipad.id }]);
    await call(relayResult, { body: { id: data.messages[0].id, ok: true }, headers: bearer(dev.token) });
    expect((await sent).data).toEqual({ unpaired: true });

    // gone from the administrator's list right away
    const listed = (await call(listDevices, { cookie: admin })).data.devices.find((d: { id: string }) => d.id === dev.id);
    expect(listed.lastStatus.paired).toEqual([operator]);
  });

  it("opens live control in this browser already paired, or shares a QR link that pairs with the PIN", async () => {
    const dev = await device();
    await call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=0" });
    const params = { id: eventId, deviceId: dev.id };
    const answer = async (pairLink: Record<string, unknown>) => {
      const { data } = await call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=5" });
      await call(relayResult, { body: { id: data.messages[0].id, ok: true, pairLink }, headers: bearer(dev.token) });
      return data.messages[0];
    };
    const urls = ["http://192.168.1.20:7420/control", "javascript:alert(1)"];

    // open: the platform asks the computer to pair this browser and returns a signed-in link
    const browserId = "b".repeat(32);
    const opening = call(liveControl, { body: { mode: "open", browserId }, params, cookie });
    const sent = await answer({ pin: "123456", controlUrls: urls, token: "rctl_abc" });
    expect(sent).toMatchObject({ kind: "pair_link", browser: { id: browserId, name: expect.stringContaining("browser") } });
    expect((await opening).data).toEqual({ links: [{ host: "192.168.1.20:7420", url: "http://192.168.1.20:7420/control#paired=rctl_abc" }] }); // only web addresses

    // share: no pairing, the QR link carries the PIN
    const sharing = call(liveControl, { body: { mode: "share" }, params, cookie });
    expect(await answer({ pin: "123456", controlUrls: urls })).toEqual({ id: expect.any(String), kind: "pair_link" });
    expect((await sharing).data).toEqual({ pin: "123456", links: [{ host: "192.168.1.20:7420", url: "http://192.168.1.20:7420/control#pin=123456" }] });

    // computers not assigned to the event are refused
    const other = await device("Other PC");
    await call(assignDevices, { method: "PUT", body: { deviceIds: [dev.id] }, params: { id: eventId }, cookie });
    expect((await call(liveControl, { body: { mode: "share" }, params: { id: eventId, deviceId: other.id }, cookie })).status).toBe(403);
  });

  it("rejects commands for other events' files and unassigned devices", async () => {
    const dev = await device();
    await call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=0" });
    const foreign = await call(relayCommand, {
      body: { command: { type: "OPEN_FILE", eventId: "00000000-0000-4000-8000-000000000009", fileId: "00000000-0000-4000-8000-000000000001" } },
      params: { id: eventId, deviceId: dev.id },
      cookie,
    });
    expect(foreign.status).toBe(422);
    await call(assignDevices, { method: "PUT", body: { deviceIds: [] }, params: { id: eventId }, cookie });
    expect((await call(relayCommand, { body: { command: { type: "NEXT" } }, params: { id: eventId, deviceId: dev.id }, cookie })).status).toBe(403);
    expect((await call(relayPoll, { cookie, url: "http://localhost:3000/api/devices/relay?wait=0" })).status).toBe(401);
  });

  it("queues sync + verify tasks for assigned devices (de-duplicated) and shows relay status", async () => {
    const dev = await device();
    const first = await call(verify, { method: "POST", params: { id: eventId }, cookie });
    expect(first.data.requested).toEqual([{ id: dev.id, name: "Stage PC", connected: false }]);
    await call(verify, { method: "POST", params: { id: eventId }, cookie });
    const { data } = await call(relayPoll, { headers: bearer(dev.token), url: "http://localhost:3000/api/devices/relay?wait=0" });
    expect(data.messages.map((m: { kind: string; task: string }) => `${m.kind}:${m.task}`)).toEqual(["task:sync", "task:verify"]);
    const ws = await call(workspace, { params: { id: eventId }, cookie });
    expect(ws.data.devices[0].relayConnected).toBe(true);
  });
});
