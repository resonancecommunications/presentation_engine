import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  canTransitionEvent,
  computeTimeline,
  EVENT_STATUS_LABELS,
  type EventCreateInput,
  type EventStatus,
  type EventUpdateInput,
} from "@resonance/shared";
import type { Db, DbOrTx } from "@/db/client";
import { events, programItems, users, type Event } from "@/db/schema";
import { conflict, invalidState, notFound } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { logActivity } from "./activity";
import { notifyReceivers } from "./notify";
import { listItems } from "./programItems";
import { itemFileMap, listFiles } from "./files";
import { listEventDevices } from "./devices";
import { listChecklist } from "./checklist";
import { listContacts } from "./contacts";
import { viewerEventIds } from "./members";

const coordinator = alias(users, "coordinator");

const eventColumns = {
  id: events.id,
  title: events.title,
  description: events.description,
  venue: events.venue,
  startsAt: events.startsAt,
  endsAt: events.endsAt,
  status: events.status,
  coordinatorId: events.coordinatorId,
  coordinatorName: coordinator.name,
  remarks: events.remarks,
  wentLiveAt: events.wentLiveAt,
  completedAt: events.completedAt,
  statusChangedAt: events.statusChangedAt,
  version: events.version,
  createdAt: events.createdAt,
  updatedAt: events.updatedAt,
};

export async function listEvents(
  db: Db,
  opts: { status?: EventStatus; includeArchived?: boolean } = {},
  /** A viewer sees only the events they joined. */
  viewer?: SessionUser,
) {
  const filters = [];
  if (viewer && viewer.role === "viewer") {
    const ids = await viewerEventIds(db, viewer.id);
    if (!ids.length) return [];
    filters.push(inArray(events.id, ids));
  }
  if (opts.status) filters.push(eq(events.status, opts.status));
  else if (!opts.includeArchived) filters.push(ne(events.status, "archived"));

  const itemCounts = db
    .select({ eventId: programItems.eventId, n: count().as("n") })
    .from(programItems)
    .groupBy(programItems.eventId)
    .as("item_counts");

  return db
    .select({ ...eventColumns, itemCount: sql<number>`coalesce(${itemCounts.n}, 0)::int` })
    .from(events)
    .leftJoin(coordinator, eq(coordinator.id, events.coordinatorId))
    .leftJoin(itemCounts, eq(itemCounts.eventId, events.id))
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(asc(events.startsAt));
}

export async function getEvent(db: DbOrTx, id: string) {
  const [row] = await db
    .select(eventColumns)
    .from(events)
    .leftJoin(coordinator, eq(coordinator.id, events.coordinatorId))
    .where(eq(events.id, id))
    .limit(1);
  if (!row) throw notFound("Event");
  return row;
}

/** Event + schedule (with assigned files) + files + computed timing: the workspace payload. */
export async function getWorkspace(db: Db, id: string, now = new Date()) {
  const event = await getEvent(db, id);
  const [rawItems, links, files, devices, checklist, contacts] = await Promise.all([
    listItems(db, id),
    itemFileMap(db, id),
    listFiles(db, id),
    listEventDevices(db, id),
    listChecklist(db, id),
    listContacts(db, id),
  ]);
  const items = rawItems.map((i) => ({ ...i, fileIds: links.get(i.id) ?? [] }));
  return { event, items, files, devices, checklist, contacts, timeline: computeTimeline(items, now), serverTime: now.toISOString() };
}

/**
 * What a viewer sees: the event, its program with live timing, and its people.
 * No files, presentation computers, checklist or internal remarks.
 */
export async function getViewerWorkspace(db: Db, id: string, now = new Date()) {
  const { remarks: _remarks, ...event } = await getEvent(db, id);
  const [rawItems, contacts] = await Promise.all([listItems(db, id), listContacts(db, id)]);
  const items = rawItems.map(({ remarks: _r, ...i }) => ({ ...i, remarks: null, fileIds: [] as string[] }));
  return { event: { ...event, remarks: null }, items, contacts, timeline: computeTimeline(items, now), serverTime: now.toISOString() };
}

export function assertEditable(event: Pick<Event, "status">): void {
  if (event.status === "archived") {
    throw invalidState("Archived events are read-only. Restore the event to make changes.");
  }
}

async function assertCoordinatorExists(db: DbOrTx, coordinatorId: string | null | undefined) {
  if (!coordinatorId) return;
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, coordinatorId));
  if (!u) throw invalidState("Assigned coordinator does not exist");
}

export async function createEvent(db: Db, user: SessionUser, input: EventCreateInput) {
  await assertCoordinatorExists(db, input.coordinatorId);
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(events)
      .values({
        title: input.title,
        description: input.description ?? null,
        venue: input.venue ?? null,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        remarks: input.remarks ?? null,
        // Default the assigned coordinator to the creator.
        coordinatorId: input.coordinatorId === undefined ? user.id : input.coordinatorId,
        createdBy: user.id,
      })
      .returning({ id: events.id });
    await logActivity(tx, created!.id, user.id, "event.created", { title: input.title });
    return getEvent(tx, created!.id);
  });
}

async function updateEventUnnotified(db: Db, user: SessionUser, id: string, input: EventUpdateInput) {
  const current = await getEvent(db, id);
  assertEditable(current);
  await assertCoordinatorExists(db, input.coordinatorId);

  const { version, ...changes } = input;
  const patch = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
  const startsAt = (patch.startsAt as Date | undefined) ?? current.startsAt;
  const endsAt = (patch.endsAt as Date | undefined) ?? current.endsAt;
  if (endsAt < startsAt) throw invalidState("End time must be after start time");

  return db.transaction(async (tx) => {
    const updated = await tx
      .update(events)
      .set({ ...patch, version: sql`${events.version} + 1`, updatedAt: new Date() })
      .where(and(eq(events.id, id), eq(events.version, version)))
      .returning({ id: events.id });
    if (updated.length === 0) {
      throw conflict("This event was changed by someone else. Reload and try again.", {
        current: await getEvent(tx, id),
      });
    }
    await logActivity(tx, id, user.id, "event.updated", { fields: Object.keys(patch) });
    return getEvent(tx, id);
  });
}

export async function changeEventStatus(
  db: Db,
  user: SessionUser,
  id: string,
  to: EventStatus,
  at: Date = new Date(),
  details: Record<string, unknown> = {},
) {
  const current = await getEvent(db, id);
  if (current.status === to) return current;
  if (!canTransitionEvent(current.status, to)) {
    throw invalidState(
      `Cannot change event from ${EVENT_STATUS_LABELS[current.status]} to ${EVENT_STATUS_LABELS[to]}`,
    );
  }
  return db.transaction(async (tx) => {
    await setEventStatus(tx, id, current, to, at);
    await logActivity(tx, id, user.id, "event.status_changed", { from: current.status, to, ...details });
    return getEvent(tx, id);
  });
}

/** Low-level status write (no transition validation). */
export async function setEventStatus(
  tx: DbOrTx,
  id: string,
  current: Pick<Event, "wentLiveAt">,
  to: EventStatus,
  at: Date = new Date(),
) {
  await tx
    .update(events)
    .set({
      status: to,
      wentLiveAt: to === "live" && !current.wentLiveAt ? at : undefined,
      completedAt: to === "completed" ? at : undefined,
      statusChangedAt: at,
      version: sql`${events.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(events.id, id));
}

export async function deleteEvent(db: Db, id: string) {
  const current = await getEvent(db, id);
  if (current.status !== "draft") {
    throw invalidState("Only draft events can be deleted. Archive the event instead.");
  }
  await db.delete(events).where(eq(events.id, id));
}

/** updateEvent, then tell the event's presentation computers to sync. */
export async function updateEvent(db: Db, user: SessionUser, id: string, input: EventUpdateInput) {
  const result = await updateEventUnnotified(db, user, id, input);
  await notifyReceivers(db, id);
  return result;
}
