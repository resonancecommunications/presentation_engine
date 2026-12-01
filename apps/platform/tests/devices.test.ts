import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as listFiles, POST as upload } from "@/app/api/events/[id]/files/route";
import { GET as manifest } from "@/app/api/events/[id]/manifest/route";
import { GET as content } from "@/app/api/files/[fileId]/content/route";
import { GET as listDevices, POST as createDevice } from "@/app/api/devices/route";
import { DELETE as deleteDevice, PATCH as patchDevice } from "@/app/api/devices/[id]/route";
import { GET as deviceMe } from "@/app/api/devices/me/route";
import { POST as syncReport } from "@/app/api/devices/sync-report/route";
import { GET as listEvents } from "@/app/api/events/route";
import { POST as uploadVersion } from "@/app/api/files/[fileId]/versions/route";
import { GET as eventDevices, PUT as assignDevices } from "@/app/api/events/[id]/devices/route";
import { GET as myEvents } from "@/app/api/devices/me/events/route";
import { GET as myEvent } from "@/app/api/devices/me/events/[id]/route";
import { POST as heartbeat } from "@/app/api/devices/heartbeat/route";
import { GET as workspace } from "@/app/api/events/[id]/route";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

let db: Db;
let admin: string;
let coord: string;
let eventId: string;
let fileId: string;

beforeEach(async () => {
  db = await setupTestDb();
  admin = (await createUserAndLogin(db, "admin")).cookie;
  coord = (await createUserAndLogin(db, "coordinator")).cookie;
  eventId = (
    await call(createEvent, {
      body: { title: "Gala", startsAt: "2026-12-01T09:00:00Z", endsAt: "2026-12-01T17:00:00Z" },
      cookie: coord,
    })
  ).data.event.id;
  fileId = (
    await call(upload, {
      raw: SAMPLES.pdf(),
      params: { id: eventId },
      cookie: coord,
      url: "http://localhost:3000/x?filename=agenda.pdf",
    })
  ).data.file.id;
});

async function register(name = "Stage PC") {
  const res = await call(createDevice, { body: { name }, cookie: admin });
  expect(res.status).toBe(201);
  return res.data as { device: { id: string; name: string }; token: string };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function assign(ids: string[], event = eventId) {
  const res = await call(assignDevices, { method: "PUT", body: { deviceIds: ids }, params: { id: event }, cookie: coord });
  expect(res.status).toBe(200);
  return res.data.devices;
}

describe("device registration", () => {
  it("only admins register devices; the token is shown once and authenticates the device", async () => {
    expect((await call(createDevice, { body: { name: "X" }, cookie: coord })).status).toBe(403);
    const { device, token } = await register();
    expect(token).toMatch(/^rdev_/);

    const me = await call(deviceMe, { headers: bearer(token) });
    expect(me.status).toBe(200);
    expect(me.data.device).toMatchObject({ id: device.id, name: "Stage PC" });

    const list = await call(listDevices, { cookie: coord });
    expect(list.data.devices[0]).not.toHaveProperty("tokenHash");
    expect(list.data.devices[0].lastSeenAt).toBeTruthy();
  });

  it("rejects unknown and revoked tokens", async () => {
    expect((await call(deviceMe, { headers: bearer("rdev_nope") })).status).toBe(401);
    expect((await call(deviceMe, {})).status).toBe(401);
    const { device, token } = await register();
    await assign([device.id]);
    const rev = await call(patchDevice, { method: "PATCH", body: { revoked: true }, params: { id: device.id }, cookie: admin });
    expect(rev.status).toBe(200);
    expect((await call(deviceMe, { headers: bearer(token) })).status).toBe(401);
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).status).toBe(401);
  });

  it("deletes a device: its token stops working like a revoked one (the app clears its files), administrators only", async () => {
    const { device, token } = await register();
    await assign([device.id]);
    expect((await call(deleteDevice, { method: "DELETE", params: { id: device.id }, cookie: coord })).status).toBe(403);
    expect((await call(deleteDevice, { method: "DELETE", params: { id: device.id }, cookie: admin })).status).toBe(200);
    const res = await call(deviceMe, { headers: bearer(token) });
    expect(res.status).toBe(401);
    expect(res.data.error.code).toBe("invalid_device_token");
    expect(((await call(listDevices, { cookie: admin })).data.devices as { id: string }[]).map((d) => d.id)).not.toContain(device.id);
    expect((await call(eventDevices, { params: { id: eventId }, cookie: coord })).data.devices).toHaveLength(0);
    expect((await call(deleteDevice, { method: "DELETE", params: { id: device.id }, cookie: admin })).status).toBe(404);
  });

  it("limits devices to receiver endpoints", async () => {
    const { device, token } = await register();
    await assign([device.id]);
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).status).toBe(200);
    expect((await call(content, { params: { fileId }, headers: bearer(token) })).status).toBe(200);
    // coordinator-only endpoints do not accept device tokens
    expect((await call(listEvents, { headers: bearer(token) })).status).toBe(401);
    expect((await call(listFiles, { params: { id: eventId }, headers: bearer(token) })).status).toBe(401);
  });
});

describe("sync reports", () => {
  it("records per-device file status and exposes it with the files", async () => {
    const { device, token } = await register();
    await assign([device.id]);
    const res = await call(syncReport, {
      body: {
        eventId,
        revision: "abc",
        files: [
          { fileId, version: 1, status: "synced" },
          { fileId: "00000000-0000-4000-8000-000000000000", version: 1, status: "synced" },
        ],
      },
      headers: bearer(token),
    });
    expect(res.status).toBe(200);
    expect(res.data.recorded).toBe(1);

    let files = (await call(listFiles, { params: { id: eventId }, cookie: coord })).data.files;
    expect(files[0].sync).toEqual([
      expect.objectContaining({ deviceId: device.id, deviceName: "Stage PC", version: 1, status: "synced", isCurrent: true }),
    ]);

    // a new version makes the device copy outdated
    await call(uploadVersion, {
      raw: Buffer.concat([SAMPLES.pdf(), Buffer.from("v2")]),
      params: { fileId },
      cookie: coord,
      url: `http://localhost:3000/x?filename=agenda.pdf`,
    });
    files = (await call(listFiles, { params: { id: eventId }, cookie: coord })).data.files;
    expect(files[0].sync[0].isCurrent).toBe(false);

    // re-report updates in place
    await call(syncReport, {
      body: { eventId, revision: "def", files: [{ fileId, version: 2, status: "corrupted", error: "checksum mismatch" }] },
      headers: bearer(token),
    });
    files = (await call(listFiles, { params: { id: eventId }, cookie: coord })).data.files;
    expect(files[0].sync[0]).toMatchObject({ version: 2, status: "corrupted", error: "checksum mismatch", isCurrent: true });
  });

  it("is device-only", async () => {
    const res = await call(syncReport, { body: { eventId, revision: "x", files: [] }, cookie: coord });
    expect(res.status).toBe(401);
  });
});

describe("event assignment", () => {
  it("restricts manifest, content and sync reports to assigned events", async () => {
    const { device, token } = await register();
    const h = bearer(token);
    expect((await call(manifest, { params: { id: eventId }, headers: h })).status).toBe(403);
    expect((await call(content, { params: { fileId }, headers: h })).status).toBe(403);
    const report = { eventId, revision: "x", files: [{ fileId, version: 1, status: "synced" }] };
    expect((await call(syncReport, { body: report, headers: h })).status).toBe(403);
    expect((await call(myEvents, { headers: h })).data.events).toEqual([]);

    const assigned = await assign([device.id]);
    expect(assigned.map((d: { id: string }) => d.id)).toEqual([device.id]);
    expect((await call(manifest, { params: { id: eventId }, headers: h })).status).toBe(200);
    expect((await call(content, { params: { fileId }, headers: h })).status).toBe(200);
    expect((await call(syncReport, { body: report, headers: h })).status).toBe(200);
    const mine = await call(myEvents, { headers: h });
    expect(mine.data.events).toEqual([expect.objectContaining({ id: eventId, title: "Gala" })]);

    await assign([]);
    expect((await call(manifest, { params: { id: eventId }, headers: h })).status).toBe(403);
  });

  it("tells a device an event's status: assigned (archived too) or synced before; nothing else", async () => {
    const { device, token } = await register();
    const h = bearer(token);
    const status = async () => {
      const r = await call(myEvent, { params: { id: eventId }, headers: h });
      return r.status === 200 ? r.data.event.status : r.status;
    };
    expect(await status()).toBe(403); // never assigned: "not on this event"

    await assign([device.id]);
    expect(await status()).toBe("draft");
    await call(syncReport, { body: { eventId, revision: "x", files: [{ fileId, version: 1, status: "synced" }] }, headers: h });

    await assign([]); // unassigned, but it still holds files from the event
    expect(await status()).toBe("draft");
    const other = await register("Other PC");
    expect((await call(myEvent, { params: { id: eventId }, headers: bearer(other.token) })).status).toBe(403);
    expect((await call(myEvent, { params: { id: "00000000-0000-4000-8000-000000000099" }, headers: bearer(other.token) })).status).toBe(404); // no such event
  });

  it("rejects revoked or unknown devices in assignments", async () => {
    const { device } = await register();
    await call(patchDevice, { method: "PATCH", body: { revoked: true }, params: { id: device.id }, cookie: admin });
    const res = await call(assignDevices, { method: "PUT", body: { deviceIds: [device.id] }, params: { id: eventId }, cookie: coord });
    expect(res.status).toBe(422);
  });

  it("records heartbeats and shows assigned devices as online in the workspace", async () => {
    const { device, token } = await register();
    await assign([device.id]);
    const hb = await call(heartbeat, {
      body: { appVersion: "0.1.0", controlUrls: ["http://192.168.1.20:7420/control"], status: { display: { connected: true } } },
      headers: bearer(token),
    });
    expect(hb.status).toBe(200);
    const ws = await call(workspace, { params: { id: eventId }, cookie: coord });
    expect(ws.data.devices).toEqual([
      expect.objectContaining({ id: device.id, online: true, controlUrls: ["http://192.168.1.20:7420/control"], appVersion: "0.1.0" }),
    ]);
    const list = await call(eventDevices, { params: { id: eventId }, cookie: coord });
    expect(list.data.devices[0].lastStatus).toEqual({ display: { connected: true } });
  });
});
