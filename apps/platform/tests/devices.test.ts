import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as listFiles, POST as upload } from "@/app/api/events/[id]/files/route";
import { GET as manifest } from "@/app/api/events/[id]/manifest/route";
import { GET as content } from "@/app/api/files/[fileId]/content/route";
import { GET as listDevices, POST as createDevice } from "@/app/api/devices/route";
import { PATCH as patchDevice } from "@/app/api/devices/[id]/route";
import { GET as deviceMe } from "@/app/api/devices/me/route";
import { POST as syncReport } from "@/app/api/devices/sync-report/route";
import { GET as listEvents } from "@/app/api/events/route";
import { POST as uploadVersion } from "@/app/api/files/[fileId]/versions/route";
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
    const rev = await call(patchDevice, { method: "PATCH", body: { revoked: true }, params: { id: device.id }, cookie: admin });
    expect(rev.status).toBe(200);
    expect((await call(deviceMe, { headers: bearer(token) })).status).toBe(401);
    expect((await call(manifest, { params: { id: eventId }, headers: bearer(token) })).status).toBe(401);
  });

  it("limits devices to receiver endpoints", async () => {
    const { token } = await register();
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
