import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { SyncReport } from "@resonance/shared";
import type { Db } from "@/db/client";
import { deviceFileStatus, devices, eventFiles } from "@/db/schema";
import { invalidState, notFound } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { getEvent } from "./events";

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
};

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

export async function revokeDevice(db: Db, id: string) {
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
  return device;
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

/** Upserts the device's reported local state for files of one event. */
export async function recordSyncReport(db: Db, device: DeviceInfo, report: SyncReport) {
  await getEvent(db, report.eventId);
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
