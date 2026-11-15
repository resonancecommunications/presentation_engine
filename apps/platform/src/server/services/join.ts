import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { and, eq, isNotNull, ne, notInArray, sql } from "drizzle-orm";
import type { JoinableEvent, JoinRequest, JoinResult } from "@resonance/shared";
import type { Db } from "@/db/client";
import { devices, eventDevices, events } from "@/db/schema";
import { AppError, invalidState, notFound } from "@/server/errors";
import { logActivity } from "./activity";
import { notifyReceivers } from "./notify";

/**
 * Joining an event from the desktop app (no terminal, no copied token).
 *
 * An administrator opens joining for an event, which creates a 6-digit PIN.
 * While it is open, the event is listed (title, date, venue only) to desktop
 * apps that ask; a computer that sends the right PIN is registered as a device
 * (or reuses its existing device) and assigned to that event only.
 *
 * Joining closes on its own after the event (end + 12 h), when the event is
 * completed or archived, and after too many wrong PINs (the administrator then
 * makes a new PIN), so the PIN cannot be guessed.
 */

export const JOIN_GRACE_MS = 12 * 60 * 60 * 1000;
export const MAX_JOIN_FAILURES = 20;
const TOKEN_PREFIX = "rdev_";
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const newPin = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

export interface JoinStatus {
  open: boolean;
  /** Only for administrators. */
  pin?: string | null;
  openedAt: string | null;
  /** Why joining is unavailable, when it is closed for a reason other than the admin. */
  closedReason?: "ended" | "completed" | "too_many_attempts" | null;
}

type JoinRow = { joinPin: string | null; joinOpenedAt: Date | null; joinFailures: number; status: string; endsAt: Date };

function closedReason(e: JoinRow, now = Date.now()): JoinStatus["closedReason"] {
  if (e.status === "completed" || e.status === "archived") return "completed";
  if (e.endsAt.getTime() + JOIN_GRACE_MS < now) return "ended";
  if (e.joinFailures >= MAX_JOIN_FAILURES) return "too_many_attempts";
  return null;
}

const isOpen = (e: JoinRow, now = Date.now()) => !!e.joinPin && !closedReason(e, now);

async function joinRow(db: Db, eventId: string) {
  const [e] = await db
    .select({ id: events.id, title: events.title, startsAt: events.startsAt, venue: events.venue, joinPin: events.joinPin, joinOpenedAt: events.joinOpenedAt, joinFailures: events.joinFailures, status: events.status, endsAt: events.endsAt })
    .from(events)
    .where(eq(events.id, eventId));
  if (!e) throw notFound("Event");
  return e;
}

export async function getJoinStatus(db: Db, eventId: string, admin: boolean): Promise<JoinStatus> {
  const e = await joinRow(db, eventId);
  return {
    open: isOpen(e),
    ...(admin ? { pin: isOpen(e) ? e.joinPin : null } : {}),
    openedAt: e.joinPin ? (e.joinOpenedAt?.toISOString() ?? null) : null,
    closedReason: e.joinPin ? closedReason(e) : null,
  };
}

/** Opens joining (or makes a new PIN); an old PIN stops working. */
export async function openJoining(db: Db, eventId: string, userId: string, renew = false): Promise<JoinStatus> {
  const e = await joinRow(db, eventId);
  const reason = closedReason({ ...e, joinFailures: 0 });
  if (reason === "completed") throw invalidState("The event is complete: computers can no longer join");
  if (reason === "ended") throw invalidState("The event has ended: computers can no longer join");
  if (e.joinPin && !renew && e.joinFailures < MAX_JOIN_FAILURES) return getJoinStatus(db, eventId, true);
  await db.update(events).set({ joinPin: newPin(), joinOpenedAt: new Date(), joinFailures: 0 }).where(eq(events.id, eventId));
  await logActivity(db, eventId, userId, renew || e.joinPin ? "event.join_pin_changed" : "event.join_opened");
  return getJoinStatus(db, eventId, true);
}

export async function closeJoining(db: Db, eventId: string, userId: string): Promise<JoinStatus> {
  const e = await joinRow(db, eventId);
  if (e.joinPin) {
    await db.update(events).set({ joinPin: null, joinOpenedAt: null, joinFailures: 0 }).where(eq(events.id, eventId));
    await logActivity(db, eventId, userId, "event.join_closed");
  }
  return getJoinStatus(db, eventId, true);
}

/** Events open for joining, as the desktop app lists them (no PIN, no details). */
export async function listJoinableEvents(db: Db): Promise<JoinableEvent[]> {
  const rows = await db
    .select({ id: events.id, title: events.title, startsAt: events.startsAt, venue: events.venue, joinPin: events.joinPin, joinOpenedAt: events.joinOpenedAt, joinFailures: events.joinFailures, status: events.status, endsAt: events.endsAt })
    .from(events)
    .where(and(isNotNull(events.joinPin), notInArray(events.status, ["completed", "archived"])))
    .orderBy(events.startsAt);
  return rows.filter((e) => isOpen(e)).map((e) => ({ id: e.id, title: e.title, startsAt: e.startsAt.toISOString(), venue: e.venue }));
}

/**
 * A computer was revoked: every event it was in that has joining open gets a
 * new PIN, so the PIN it used cannot bring it straight back. To rejoin, it
 * finds the event on the network again and is given the new PIN.
 */
export async function renewPinsAfterRevoke(db: Db, deviceId: string, deviceName: string, userId: string | null): Promise<string[]> {
  const rows = await db
    .select({ id: events.id, joinPin: events.joinPin, joinOpenedAt: events.joinOpenedAt, joinFailures: events.joinFailures, status: events.status, endsAt: events.endsAt })
    .from(eventDevices)
    .innerJoin(events, eq(events.id, eventDevices.eventId))
    .where(eq(eventDevices.deviceId, deviceId));
  const renewed: string[] = [];
  for (const e of rows.filter((r) => isOpen(r))) {
    await db.update(events).set({ joinPin: newPin(), joinOpenedAt: new Date(), joinFailures: 0 }).where(eq(events.id, e.id));
    await logActivity(db, e.id, userId, "event.join_pin_changed", { revokedDevice: deviceName });
    renewed.push(e.id);
  }
  return renewed;
}

const samePin = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * A computer joins with the event PIN. Creates its device (or reuses the one
 * its token belongs to) and assigns it to this event only: it leaves any
 * other event (files already on the computer stay until purged).
 */
export async function joinEvent(db: Db, input: JoinRequest, ip: string | null): Promise<JoinResult> {
  const e = await joinRow(db, input.eventId).catch(() => {
    throw new AppError(404, "join_closed", "This event is not open for joining");
  });
  if (!isOpen(e)) {
    throw new AppError(
      403,
      "join_closed",
      closedReason(e) === "too_many_attempts" ? "Too many wrong PINs: ask an administrator for a new PIN" : "Joining is closed for this event",
    );
  }
  if (!samePin(input.pin, e.joinPin!)) {
    await db.update(events).set({ joinFailures: sql`${events.joinFailures} + 1` }).where(eq(events.id, e.id));
    throw new AppError(401, "wrong_pin", "Wrong PIN");
  }

  const existing = input.deviceToken
    ? (
        await db
          .select({ id: devices.id, name: devices.name, revokedAt: devices.revokedAt })
          .from(devices)
          .where(eq(devices.tokenHash, hashToken(input.deviceToken)))
      )[0]
    : undefined;

  const result = await db.transaction(async (tx) => {
    let device: { id: string; name: string };
    let token: string | null = null;
    if (existing && !existing.revokedAt) {
      device = { id: existing.id, name: existing.name };
      await tx.update(devices).set({ lastSeenAt: new Date(), lastIp: ip }).where(eq(devices.id, existing.id));
    } else {
      token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
      const [row] = await tx.insert(devices).values({ name: input.computerName, tokenHash: hashToken(token), createdBy: null, lastSeenAt: new Date(), lastIp: ip }).returning({ id: devices.id, name: devices.name });
      device = row!;
    }
    // One event at a time: leave every other event.
    const left = await tx
      .delete(eventDevices)
      .where(and(eq(eventDevices.deviceId, device.id), ne(eventDevices.eventId, e.id)))
      .returning({ eventId: eventDevices.eventId });
    await tx.insert(eventDevices).values({ eventId: e.id, deviceId: device.id }).onConflictDoNothing();
    await logActivity(tx, e.id, null, "device.joined", { device: device.name, newDevice: token !== null });
    for (const l of left) await logActivity(tx, l.eventId, null, "device.left", { device: device.name, joined: e.title });
    return { device, token };
  });

  await notifyReceivers(db, e.id);
  return { ...result, event: { id: e.id, title: e.title, startsAt: e.startsAt.toISOString(), venue: e.venue } };
}
