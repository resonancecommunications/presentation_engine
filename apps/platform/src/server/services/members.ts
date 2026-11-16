import { randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { isStaff, type UserRole } from "@resonance/shared";
import type { Db, DbOrTx } from "@/db/client";
import { eventMembers, events, pushSubscriptions, users } from "@/db/schema";
import { AppError, conflict, invalidState, notFound } from "@/server/errors";
import { hashPassword } from "@/server/auth/password";
import type { SessionUser } from "@/server/auth/session";
import { logActivity } from "./activity";

/**
 * People on an event.
 *
 * Staff (administrators, coordinators) see every event. A viewer sees only the
 * events they joined by scanning the administrator's QR code (an invite secret
 * per event). `event_members` also keeps everyone's notification preference.
 */

const newInvite = () => randomBytes(24).toString("base64url");

/** Staff: any event. Viewers: only events they joined. Throws 404 for viewers elsewhere (no probing). */
export async function assertEventAccess(db: DbOrTx, user: SessionUser, eventId: string): Promise<void> {
  if (isStaff(user.role)) {
    const [e] = await db.select({ id: events.id }).from(events).where(eq(events.id, eventId));
    if (!e) throw notFound("Event");
    return;
  }
  const [m] = await db
    .select({ eventId: eventMembers.eventId })
    .from(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, user.id), eq(eventMembers.access, "viewer")));
  if (!m) throw notFound("Event");
}

/** Event ids a viewer may see. */
export async function viewerEventIds(db: DbOrTx, userId: string): Promise<string[]> {
  const rows = await db
    .select({ eventId: eventMembers.eventId })
    .from(eventMembers)
    .where(and(eq(eventMembers.userId, userId), eq(eventMembers.access, "viewer")));
  return rows.map((r) => r.eventId);
}

// ------------------------------------------------------------------ invite (admin)

export interface ViewerInviteStatus {
  open: boolean;
  /** Only for administrators. */
  token?: string | null;
  openedAt: string | null;
}

async function inviteRow(db: DbOrTx, eventId: string) {
  const [e] = await db
    .select({ id: events.id, title: events.title, startsAt: events.startsAt, venue: events.venue, status: events.status, viewerInvite: events.viewerInvite, viewerInviteOpenedAt: events.viewerInviteOpenedAt })
    .from(events)
    .where(eq(events.id, eventId));
  if (!e) throw notFound("Event");
  return e;
}

export async function getViewerInvite(db: Db, eventId: string): Promise<ViewerInviteStatus> {
  const e = await inviteRow(db, eventId);
  return { open: !!e.viewerInvite, token: e.viewerInvite, openedAt: e.viewerInviteOpenedAt?.toISOString() ?? null };
}

/** Opens the invite (or makes a new code: an old QR code stops working). */
export async function openViewerInvite(db: Db, eventId: string, userId: string, renew = false): Promise<ViewerInviteStatus> {
  const e = await inviteRow(db, eventId);
  if (e.status === "archived") throw invalidState("Archived events cannot take new viewers");
  if (e.viewerInvite && !renew) return getViewerInvite(db, eventId);
  await db.update(events).set({ viewerInvite: newInvite(), viewerInviteOpenedAt: new Date() }).where(eq(events.id, eventId));
  await logActivity(db, eventId, userId, e.viewerInvite ? "viewers.invite_renewed" : "viewers.invite_opened");
  return getViewerInvite(db, eventId);
}

export async function closeViewerInvite(db: Db, eventId: string, userId: string): Promise<ViewerInviteStatus> {
  const e = await inviteRow(db, eventId);
  if (e.viewerInvite) {
    await db.update(events).set({ viewerInvite: null, viewerInviteOpenedAt: null }).where(eq(events.id, eventId));
    await logActivity(db, eventId, userId, "viewers.invite_closed");
  }
  return getViewerInvite(db, eventId);
}

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The event an invite code opens, or 404 when it is closed / renewed / wrong. */
export async function eventForInvite(db: DbOrTx, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new AppError(404, "invite_closed", "This invite is closed or no longer valid");
  const [e] = await db
    .select({ id: events.id, title: events.title, startsAt: events.startsAt, venue: events.venue, status: events.status, viewerInvite: events.viewerInvite })
    .from(events)
    .where(eq(events.viewerInvite, token));
  if (!e || !e.viewerInvite || !sameSecret(e.viewerInvite, token) || e.status === "archived") {
    throw new AppError(404, "invite_closed", "This invite is closed or no longer valid");
  }
  return { id: e.id, title: e.title, startsAt: e.startsAt.toISOString(), venue: e.venue };
}

/**
 * A signed-in person accepts an invite. Viewers get access to the event;
 * staff already see it, so they are only added for its notifications.
 */
export async function acceptInvite(db: Db, user: { id: string; name: string; role: UserRole }, token: string) {
  const event = await eventForInvite(db, token);
  const access = isStaff(user.role) ? ("staff" as const) : ("viewer" as const);
  const inserted = await db.insert(eventMembers).values({ eventId: event.id, userId: user.id, access }).onConflictDoNothing().returning({ userId: eventMembers.userId });
  if (inserted.length && access === "viewer") await logActivity(db, event.id, user.id, "viewers.joined", { name: user.name });
  return event;
}

/** Someone without an account scans the QR code: a viewer account, added to the event. */
export async function signUpViewer(db: Db, token: string, input: { name: string; email: string; password: string }) {
  await eventForInvite(db, token);
  const email = input.email.trim().toLowerCase();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing) throw conflict("An account with this email already exists. Sign in to join the event.");
  const [user] = await db
    .insert(users)
    .values({ email, name: input.name.trim(), role: "viewer", passwordHash: await hashPassword(input.password) })
    .returning({ id: users.id, email: users.email, name: users.name, role: users.role });
  const event = await acceptInvite(db, user!, token);
  return { user: user!, event };
}

// ------------------------------------------------------------------ viewers of an event (admin)

/** The event's viewers, with the devices they get notifications on (one per browser / installed app). */
export async function listViewers(db: Db, eventId: string) {
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, isActive: users.isActive, joinedAt: eventMembers.joinedAt, notify: eventMembers.notify })
    .from(eventMembers)
    .innerJoin(users, eq(users.id, eventMembers.userId))
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.access, "viewer")))
    .orderBy(asc(users.name));
  const subs = rows.length
    ? await db
        .select({ userId: pushSubscriptions.userId, id: pushSubscriptions.id, userAgent: pushSubscriptions.userAgent, createdAt: pushSubscriptions.createdAt, lastOkAt: pushSubscriptions.lastOkAt })
        .from(pushSubscriptions)
        .where(inArray(pushSubscriptions.userId, rows.map((r) => r.id)))
    : [];
  return rows.map((r) => ({
    ...r,
    devices: subs.filter((d) => d.userId === r.id).map(({ id, userAgent, createdAt, lastOkAt }) => ({ id, userAgent, createdAt, lastOkAt })),
  }));
}

export async function removeViewer(db: Db, eventId: string, userId: string, by: string) {
  const [gone] = await db
    .delete(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId), eq(eventMembers.access, "viewer")))
    .returning({ userId: eventMembers.userId });
  if (!gone) throw notFound("Viewer");
  const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  await logActivity(db, eventId, by, "viewers.removed", { name: u?.name ?? "" });
}

// ------------------------------------------------------------------ notifications

/** Whether this person gets push notifications for the event's updates. */
export async function getNotify(db: Db, user: SessionUser, eventId: string): Promise<boolean> {
  const [m] = await db.select({ notify: eventMembers.notify }).from(eventMembers).where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, user.id)));
  if (m) return m.notify;
  if (!isStaff(user.role)) return false;
  const [e] = await db.select({ coordinatorId: events.coordinatorId }).from(events).where(eq(events.id, eventId));
  return e?.coordinatorId === user.id;
}

export async function setNotify(db: Db, user: SessionUser, eventId: string, notify: boolean): Promise<boolean> {
  await assertEventAccess(db, user, eventId);
  if (!isStaff(user.role)) {
    await db.update(eventMembers).set({ notify }).where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, user.id)));
    return notify;
  }
  await db
    .insert(eventMembers)
    .values({ eventId, userId: user.id, access: "staff", notify })
    .onConflictDoUpdate({ target: [eventMembers.eventId, eventMembers.userId], set: { notify } });
  return notify;
}

/** Everyone to notify about an event's update: members with notify on, and its coordinator unless they turned it off. */
export async function notifyRecipients(db: DbOrTx, eventId: string, exceptUserId: string | null): Promise<string[]> {
  const members = await db.select({ userId: eventMembers.userId, notify: eventMembers.notify }).from(eventMembers).where(eq(eventMembers.eventId, eventId));
  const ids = new Set(members.filter((m) => m.notify).map((m) => m.userId));
  const optedOut = new Set(members.filter((m) => !m.notify).map((m) => m.userId));
  const [e] = await db.select({ coordinatorId: events.coordinatorId }).from(events).where(eq(events.id, eventId));
  if (e?.coordinatorId && !optedOut.has(e.coordinatorId)) ids.add(e.coordinatorId);
  if (exceptUserId) ids.delete(exceptUserId);
  if (!ids.size) return [];
  const active = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, [...ids]), eq(users.isActive, true)));
  return active.map((u) => u.id);
}
