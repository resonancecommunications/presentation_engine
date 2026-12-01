import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { DeviceEvent, Heartbeat, SyncReport } from "@resonance/shared";
import type { Db } from "@/db/client";
import { deviceFileStatus, devices, eventDevices, eventFiles, events } from "@/db/schema";
import { forbidden, invalidState, notFound } from "@/server/errors";
import { logActivity } from "./activity";
import { notifyReceivers } from "./notify";
import { renewPinsAfterRevoke } from "./join";
import type { SessionUser } from "@/server/auth/session";
import { assertEditable, getEvent } from "./events";
import { getRelay } from "@/server/relay";

/**
 * Presentation computers authenticate as devices, not users. An admin
 * registers a device and receives a token once; only its SHA-256 is stored.
 */

export interface DeviceInfo {
  id: string;
  name: string;
}

const TOKEN_PREFIX = "rdev_";
const TOUCH_INTERVAL_MS = 60_000;
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

const publicColumns = {
  id: devices.id,
  name: devices.name,
  createdAt: devices.createdAt,
  lastSeenAt: devices.lastSeenAt,
  lastIp: devices.lastIp,
  revokedAt: devices.revokedAt,
  controlUrls: devices.controlUrls,
  appVersion: devices.appVersion,
  lastStatus: devices.lastStatus,
};

/** A device counts as online if it sent a heartbeat within this window. */
export const ONLINE_WINDOW_MS = 2 * 60 * 1000;

export async function createDevice(db: Db, user: SessionUser, name: string) {
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const [device] = await db
    .insert(devices)
    .values({ name, tokenHash: hashToken(token), createdBy: user.id })
    .returning(publicColumns);
  return { device: device!, token };
}

export async function listDevices(db: Db) {
  return db.select(publicColumns).from(devices).orderBy(asc(devices.name));
}

/**
 * Revokes a presentation computer. Its token stops working at once; the
 * computer notices at its next platform request (its relay poll is released so
 * that happens within seconds when it is online), deletes its event files and
 * goes back to "Join an event". Events it was in get a new join PIN.
 */
export async function revokeDevice(db: Db, id: string, userId: string | null = null) {
  const [device] = await db
    .update(devices)
    .set({ revokedAt: new Date() })
    .where(and(eq(devices.id, id), isNull(devices.revokedAt)))
    .returning(publicColumns);
  if (!device) {
    const [exists] = await db.select({ id: devices.id }).from(devices).where(eq(devices.id, id));
    if (!exists) throw notFound("Device");
    throw invalidState("Device is already revoked");
  }
  await renewPinsAfterRevoke(db, device.id, device.name, userId);
  getRelay().release(device.id);
  return device;
}

/**
 * Deletes a presentation computer. If it wasn't revoked, it is revoked first
 * (its events get a new join PIN, its live connection is dropped). Its token
 * then no longer exists, which the desktop app treats like a revocation: it
 * deletes the event files it stored and goes back to "Join an event".
 */
export async function deleteDevice(db: Db, id: string, userId: string | null = null) {
  const [device] = await db.select(publicColumns).from(devices).where(eq(devices.id, id));
  if (!device) throw notFound("Device");
  if (!device.revokedAt) await renewPinsAfterRevoke(db, device.id, device.name, userId);
  getRelay().release(device.id);
  await db.delete(devices).where(eq(devices.id, id));
}

/**
 * Administrator unpairs a tablet from a presentation computer. Tablets cannot
 * unpair themselves; the request is relayed to the receiver, which revokes the
 * tablet's token and closes its connection.
 */
export async function unpairController(db: Db, deviceId: string, controllerId: string): Promise<void> {
  const [device] = await db.select(publicColumns).from(devices).where(eq(devices.id, deviceId));
  if (!device) throw notFound("Device");
  if (device.revokedAt) throw invalidState("Device is revoked");
  const status = (device.lastStatus ?? {}) as { paired?: { id: string; operator?: boolean }[] };
  const known = status.paired?.find((c) => c.id === controllerId);
  if (!known) throw notFound("Paired tablet");
  if (known.operator) throw invalidState("The operator console on the presentation computer cannot be unpaired");
  const result = await getRelay().sendUnpair(deviceId, controllerId);
  // Unpaired now, or already gone on the receiver: drop it from the list either way.
  if (!result.ok && result.error !== "This tablet is no longer paired") throw invalidState(result.error ?? "The presentation computer could not unpair the tablet");
  await db
    .update(devices)
    .set({ lastStatus: { ...status, paired: status.paired!.filter((c) => c.id !== controllerId) } })
    .where(eq(devices.id, deviceId));
}

export async function authenticateDevice(db: Db, token: string, ip: string | null): Promise<DeviceInfo | null> {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
  const [d] = await db
    .select({ id: devices.id, name: devices.name, lastSeenAt: devices.lastSeenAt })
    .from(devices)
    .where(and(eq(devices.tokenHash, hashToken(token)), isNull(devices.revokedAt)))
    .limit(1);
  if (!d) return null;
  if (!d.lastSeenAt || Date.now() - d.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.update(devices).set({ lastSeenAt: new Date(), lastIp: ip }).where(eq(devices.id, d.id));
  }
  return { id: d.id, name: d.name };
}

/** Throws unless the device is assigned to the event. Unknown events look the same (no probing). */
export async function assertDeviceAssigned(db: Db, deviceId: string, eventId: string): Promise<void> {
  const [row] = await db
    .select({ eventId: eventDevices.eventId })
    .from(eventDevices)
    .where(and(eq(eventDevices.deviceId, deviceId), eq(eventDevices.eventId, eventId)));
  if (!row) throw forbidden("This device is not assigned to the event");
}

/** Events assigned to a device (archived events excluded). */
export async function listDeviceEvents(db: Db, deviceId: string): Promise<DeviceEvent[]> {
  const rows = await db
    .select({ id: events.id, title: events.title, startsAt: events.startsAt, endsAt: events.endsAt, status: events.status })
    .from(eventDevices)
    .innerJoin(events, eq(events.id, eventDevices.eventId))
    .where(and(eq(eventDevices.deviceId, deviceId), ne(events.status, "archived")))
    .orderBy(asc(events.startsAt));
  return rows.map((r) => ({ ...r, startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString() }));
}

/**
 * One event as this device may see it: assigned now (any status, archived
 * included), or assigned before and synced (it still has files from it).
 * Lets the desktop app confirm an event is completed before deleting its
 * local copy.
 */
export async function getDeviceEvent(db: Db, deviceId: string, eventId: string): Promise<DeviceEvent> {
  const [row] = await db
    .select({ id: events.id, title: events.title, startsAt: events.startsAt, endsAt: events.endsAt, status: events.status })
    .from(events)
    .where(
      and(
        eq(events.id, eventId),
        sql`(exists (select 1 from ${eventDevices} where ${eventDevices.eventId} = ${events.id} and ${eventDevices.deviceId} = ${deviceId})
          or exists (select 1 from ${deviceFileStatus} join ${eventFiles} on ${eventFiles.id} = ${deviceFileStatus.fileId}
                     where ${eventFiles.eventId} = ${events.id} and ${deviceFileStatus.deviceId} = ${deviceId}))`,
      ),
    );
  if (!row) {
    // Tells the computer "you are not on this event" (it deletes its copy) apart from "no such event".
    const [exists] = await db.select({ id: events.id }).from(events).where(eq(events.id, eventId));
    if (exists) throw forbidden("This device is not on the event");
    throw notFound("Event");
  }
  return { ...row, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() };
}

/** Devices assigned to an event, with online state. */
export async function listEventDevices(db: Db, eventId: string) {
  const rows = await db
    .select(publicColumns)
    .from(eventDevices)
    .innerJoin(devices, eq(devices.id, eventDevices.deviceId))
    .where(eq(eventDevices.eventId, eventId))
    .orderBy(asc(devices.name));
  const now = Date.now();
  const relay = getRelay();
  return rows.map((d) => ({
    ...d,
    online: !d.revokedAt && !!d.lastSeenAt && now - d.lastSeenAt.getTime() < ONLINE_WINDOW_MS,
    /** Holding a relay poll: commands from the workspace reach it immediately. */
    relayConnected: !d.revokedAt && relay.isConnected(d.id),
  }));
}

async function setEventDevicesUnnotified(db: Db, user: SessionUser, eventId: string, deviceIds: string[]) {
  assertEditable(await getEvent(db, eventId));
  const unique = [...new Set(deviceIds)];
  // Computers already on the event may stay (even revoked ones); only newly added ones must be active.
  const current = new Set((await db.select({ id: eventDevices.deviceId }).from(eventDevices).where(eq(eventDevices.eventId, eventId))).map((r) => r.id));
  await assertActiveDevices(db, unique.filter((id) => !current.has(id)));
  await db.transaction(async (tx) => {
    await tx.delete(eventDevices).where(eq(eventDevices.eventId, eventId));
    if (unique.length) await tx.insert(eventDevices).values(unique.map((deviceId) => ({ eventId, deviceId })));
    await logActivity(tx, eventId, user.id, "event.devices_changed", { deviceCount: unique.length });
  });
  return listEventDevices(db, eventId);
}

async function assertActiveDevices(db: Db, ids: string[]) {
  if (!ids.length) return;
  const found = await db
    .select({ id: devices.id })
    .from(devices)
    .where(and(inArray(devices.id, ids), isNull(devices.revokedAt)));
  if (found.length !== ids.length) throw invalidState("Unknown or revoked device");
}

/** Adds presentation computers to the event (removing one is removeDeviceFromEvent, with its own confirmation). */
export async function addEventDevices(db: Db, user: SessionUser, eventId: string, deviceIds: string[]) {
  assertEditable(await getEvent(db, eventId));
  const current = new Set((await db.select({ id: eventDevices.deviceId }).from(eventDevices).where(eq(eventDevices.eventId, eventId))).map((r) => r.id));
  const unique = [...new Set(deviceIds)].filter((id) => !current.has(id));
  await assertActiveDevices(db, unique);
  const added = unique.length ? await db.insert(eventDevices).values(unique.map((deviceId) => ({ eventId, deviceId }))).onConflictDoNothing().returning({ deviceId: eventDevices.deviceId }) : [];
  if (added.length) {
    const names = await db.select({ name: devices.name }).from(devices).where(inArray(devices.id, added.map((a) => a.deviceId)));
    await logActivity(db, eventId, user.id, "device.assigned", { device: names.map((n) => n.name).join(", ") });
    await notifyReceivers(db, eventId);
  }
  return listEventDevices(db, eventId);
}

export async function recordHeartbeat(db: Db, device: DeviceInfo, hb: Heartbeat, ip: string | null) {
  await db
    .update(devices)
    .set({
      lastSeenAt: new Date(),
      lastIp: ip,
      controlUrls: hb.controlUrls,
      appVersion: hb.appVersion,
      lastStatus: hb.status ?? null,
    })
    .where(eq(devices.id, device.id));
}

/** Upserts the device's reported local state for files of one event. */
export async function recordSyncReport(db: Db, device: DeviceInfo, report: SyncReport) {
  await getEvent(db, report.eventId);
  await assertDeviceAssigned(db, device.id, report.eventId);
  const fileIds = [...new Set(report.files.map((f) => f.fileId))];
  if (fileIds.length === 0) return { recorded: 0 };
  const owned = await db
    .select({ id: eventFiles.id })
    .from(eventFiles)
    .where(and(eq(eventFiles.eventId, report.eventId), inArray(eventFiles.id, fileIds)));
  const ownedIds = new Set(owned.map((o) => o.id));
  // Files deleted on the platform since the device synced are ignored.
  const rows = report.files
    .filter((f) => ownedIds.has(f.fileId))
    .map((f) => ({
      deviceId: device.id,
      fileId: f.fileId,
      version: f.version,
      status: f.status,
      error: f.error ?? null,
      reportedAt: new Date(),
    }));
  if (rows.length) {
    await db
      .insert(deviceFileStatus)
      .values(rows)
      .onConflictDoUpdate({
        target: [deviceFileStatus.deviceId, deviceFileStatus.fileId],
        set: {
          version: sql`excluded.version`,
          status: sql`excluded.status`,
          error: sql`excluded.error`,
          reportedAt: sql`excluded.reported_at`,
        },
      });
  }
  return { recorded: rows.length };
}

/** setEventDevices, then tell the event's presentation computers to sync. */
export async function setEventDevices(db: Db, user: SessionUser, eventId: string, deviceIds: string[]) {
  const before = (await listEventDevices(db, eventId)).map((d) => d.id);
  const result = await setEventDevicesUnnotified(db, user, eventId, deviceIds);
  await notifyReceivers(db, eventId);
  // Computers taken off the event sync now: they delete its files and go back to "Join an event".
  for (const id of before.filter((d) => !deviceIds.includes(d))) nudge(id, eventId);
  return result;
}

const nudge = (deviceId: string, eventId: string) => {
  try {
    getRelay().sendTask(deviceId, "sync", eventId);
  } catch {
    /* not connected: it notices at its next sync */
  }
};

/**
 * Takes one presentation computer off the event: staff remove it from the
 * workspace (by = user), or the computer leaves from the desktop app
 * (by = null). The computer deletes the event's files at its next sync,
 * which is prompted right away when it is online.
 */
export async function removeDeviceFromEvent(db: Db, by: SessionUser | null, eventId: string, deviceId: string) {
  assertEditable(await getEvent(db, eventId));
  const [d] = await db.select({ name: devices.name }).from(devices).where(eq(devices.id, deviceId));
  const gone = await db
    .delete(eventDevices)
    .where(and(eq(eventDevices.eventId, eventId), eq(eventDevices.deviceId, deviceId)))
    .returning({ deviceId: eventDevices.deviceId });
  if (!gone.length) throw notFound("Presentation computer on this event");
  await logActivity(db, eventId, by?.id ?? null, by ? "device.removed" : "device.left", { device: d?.name ?? "", ...(by ? {} : { byComputer: true }) });
  if (by) nudge(deviceId, eventId);
  return listEventDevices(db, eventId);
}
