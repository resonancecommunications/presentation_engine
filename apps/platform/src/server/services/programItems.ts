import { and, asc, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import {
  applyItemStatusTimes,
  canTransitionItem,
  ITEM_STATUS_LABELS,
  type ItemStatusInput,
  type ProgramItemCreateInput,
  type ProgramItemUpdateInput,
} from "@resonance/shared";
import type { Db, DbOrTx } from "@/db/client";
import { programItems, type ProgramItem } from "@/db/schema";
import { conflict, forbidden, invalidState, notFound } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { logActivity } from "./activity";
import { notifyReceivers } from "./notify";
import { assertEditable, getEvent, setEventStatus } from "./events";

export async function listItems(db: DbOrTx, eventId: string): Promise<ProgramItem[]> {
  return db
    .select()
    .from(programItems)
    .where(eq(programItems.eventId, eventId))
    .orderBy(asc(programItems.displayOrder), asc(programItems.plannedStart));
}

async function getItem(db: DbOrTx, eventId: string, itemId: string): Promise<ProgramItem> {
  const [item] = await db
    .select()
    .from(programItems)
    .where(and(eq(programItems.id, itemId), eq(programItems.eventId, eventId)))
    .limit(1);
  if (!item) throw notFound("Program item");
  return item;
}

/** Rewrites display_order as 0..n-1 following the given id order. */
async function writeOrder(tx: DbOrTx, ids: string[]) {
  for (const [i, id] of ids.entries()) {
    await tx.update(programItems).set({ displayOrder: i }).where(eq(programItems.id, id));
  }
}

/**
 * New items are inserted chronologically: after the last item whose planned
 * start is at or before the new one. Manual reordering is preserved otherwise.
 */
async function createItemUnnotified(
  db: Db,
  user: SessionUser,
  eventId: string,
  input: ProgramItemCreateInput,
) {
  const event = await getEvent(db, eventId);
  assertEditable(event);
  return db.transaction(async (tx) => {
    const existing = await listItems(tx, eventId);
    let insertAt = existing.length;
    for (let i = existing.length - 1; i >= 0; i--) {
      if (existing[i]!.plannedStart.getTime() <= input.plannedStart.getTime()) {
        insertAt = i + 1;
        break;
      }
      insertAt = i;
    }
    const [created] = await tx
      .insert(programItems)
      .values({
        eventId,
        title: input.title,
        description: input.description ?? null,
        plannedStart: input.plannedStart,
        durationMinutes: input.durationMinutes,
        remarks: input.remarks ?? null,
        displayOrder: insertAt,
      })
      .returning();
    const ids = existing.map((i) => i.id);
    ids.splice(insertAt, 0, created!.id);
    await writeOrder(tx, ids);
    await logActivity(tx, eventId, user.id, "item.created", { itemId: created!.id, title: input.title });
    return getItem(tx, eventId, created!.id);
  });
}

async function updateItemUnnotified(
  db: Db,
  user: SessionUser,
  eventId: string,
  itemId: string,
  input: ProgramItemUpdateInput,
) {
  const event = await getEvent(db, eventId);
  assertEditable(event);
  const current = await getItem(db, eventId, itemId);
  const { version, ...changes } = input;
  const patch = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));

  const actualStart = patch.actualStart === undefined ? current.actualStart : (patch.actualStart as Date | null);
  const actualEnd = patch.actualEnd === undefined ? current.actualEnd : (patch.actualEnd as Date | null);
  if (actualStart && actualEnd && actualEnd < actualStart) {
    throw invalidState("Actual end cannot be before actual start");
  }

  return db.transaction(async (tx) => {
    const updated = await tx
      .update(programItems)
      .set({ ...patch, version: sql`${programItems.version} + 1`, updatedAt: new Date() })
      .where(
        and(
          eq(programItems.id, itemId),
          eq(programItems.eventId, eventId),
          eq(programItems.version, version),
        ),
      )
      .returning({ id: programItems.id });
    if (updated.length === 0) {
      throw conflict("This program item was changed by someone else. Reload and try again.", {
        current: await getItem(tx, eventId, itemId),
      });
    }
    await logActivity(tx, eventId, user.id, "item.updated", {
      itemId,
      title: current.title,
      fields: Object.keys(patch),
    });
    return getItem(tx, eventId, itemId);
  });
}

async function deleteItemUnnotified(db: Db, user: SessionUser, eventId: string, itemId: string) {
  const event = await getEvent(db, eventId);
  assertEditable(event);
  const item = await getItem(db, eventId, itemId);
  await db.transaction(async (tx) => {
    await tx.delete(programItems).where(eq(programItems.id, itemId));
    const remaining = await listItems(tx, eventId);
    await writeOrder(tx, remaining.map((i) => i.id));
    await logActivity(tx, eventId, user.id, "item.deleted", { itemId, title: item.title });
  });
}

async function reorderItemsUnnotified(db: Db, user: SessionUser, eventId: string, itemIds: string[]) {
  const event = await getEvent(db, eventId);
  assertEditable(event);
  return db.transaction(async (tx) => {
    const existing = await listItems(tx, eventId);
    const known = new Set(existing.map((i) => i.id));
    if (itemIds.length !== known.size || new Set(itemIds).size !== itemIds.length || !itemIds.every((id) => known.has(id))) {
      throw invalidState("Reorder must include every program item of the event exactly once");
    }
    await writeOrder(tx, itemIds);
    await logActivity(tx, eventId, user.id, "item.reordered", {});
    return listItems(tx, eventId);
  });
}

/**
 * Live status change. Not version-checked: during an event the latest tap
 * wins, and the activity log keeps the full history.
 */
/** Running the program (start, complete, delay, skip) is the coordinators' job, never the administrator's. */
export function assertRunsTheShow(user: SessionUser): void {
  if (user.role === "admin") throw forbidden("Only coordinators start, complete, delay or skip program items");
}

export async function setItemStatus(
  db: Db,
  user: SessionUser,
  eventId: string,
  itemId: string,
  input: ItemStatusInput,
  /** When the coordinator acted (offline sync passes the original tap time). */
  at: Date = new Date(),
  details: Record<string, unknown> = {},
) {
  assertRunsTheShow(user);
  const event = await getEvent(db, eventId);
  assertEditable(event);
  const item = await getItem(db, eventId, itemId);
  if (item.status === input.status) return { item, autoCompleted: [] as string[] };
  if (!canTransitionItem(item.status, input.status)) {
    throw invalidState(
      `Cannot change "${item.title}" from ${ITEM_STATUS_LABELS[item.status]} to ${ITEM_STATUS_LABELS[input.status]}`,
    );
  }

  return db.transaction(async (tx) => {
    const now = at;
    const autoCompleted: string[] = [];

    if (input.status === "in_progress" && input.completePrevious) {
      const running = await tx
        .select()
        .from(programItems)
        .where(
          and(
            eq(programItems.eventId, eventId),
            eq(programItems.status, "in_progress"),
            ne(programItems.id, itemId),
            // An offline op from the past must not end items started after it.
            or(isNull(programItems.statusChangedAt), lte(programItems.statusChangedAt, now)),
          ),
        );
      for (const r of running) {
        await tx
          .update(programItems)
          .set({
            status: "completed",
            actualEnd: now,
            statusChangedAt: now,
            version: sql`${programItems.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(programItems.id, r.id));
        autoCompleted.push(r.id);
        await logActivity(tx, eventId, user.id, "item.status_changed", {
          itemId: r.id,
          title: r.title,
          from: "in_progress",
          to: "completed",
          automatic: true,
        });
      }
    }

    const times = applyItemStatusTimes(item, input.status, now);
    await tx
      .update(programItems)
      .set({
        status: input.status,
        ...times,
        statusChangedAt: now,
        version: sql`${programItems.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(programItems.id, itemId));
    await logActivity(tx, eventId, user.id, "item.status_changed", {
      itemId,
      title: item.title,
      from: item.status,
      to: input.status,
      ...details,
    });

    // Starting the first item of a Ready event takes the event live.
    if (input.status === "in_progress" && event.status === "ready") {
      await setEventStatus(tx, eventId, event, "live", now);
      await logActivity(tx, eventId, user.id, "event.status_changed", {
        from: "ready",
        to: "live",
        automatic: true,
        ...details,
      });
    }

    return { item: await getItem(tx, eventId, itemId), autoCompleted };
  });
}

/** createItem, then tell the event's presentation computers to sync. */
export async function createItem(db: Db, user: SessionUser, eventId: string, input: ProgramItemCreateInput) {
  const result = await createItemUnnotified(db, user, eventId, input);
  await notifyReceivers(db, eventId);
  return result;
}

/** updateItem, then tell the event's presentation computers to sync. */
export async function updateItem(db: Db, user: SessionUser, eventId: string, itemId: string, input: ProgramItemUpdateInput) {
  const result = await updateItemUnnotified(db, user, eventId, itemId, input);
  await notifyReceivers(db, eventId);
  return result;
}

/** deleteItem, then tell the event's presentation computers to sync. */
export async function deleteItem(db: Db, user: SessionUser, eventId: string, itemId: string) {
  const result = await deleteItemUnnotified(db, user, eventId, itemId);
  await notifyReceivers(db, eventId);
  return result;
}

/** reorderItems, then tell the event's presentation computers to sync. */
export async function reorderItems(db: Db, user: SessionUser, eventId: string, itemIds: string[]) {
  const result = await reorderItemsUnnotified(db, user, eventId, itemIds);
  await notifyReceivers(db, eventId);
  return result;
}
