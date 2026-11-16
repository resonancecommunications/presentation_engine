import { and, eq, inArray, sql } from "drizzle-orm";
import {
  EVENT_STATUS_LABELS,
  ITEM_STATUS_LABELS,
  mergeRemarks,
  type SyncOp,
  type SyncOpResult,
  type SyncResultStatus,
} from "@resonance/shared";
import type { Db } from "@/db/client";
import { checklistItems, events, programItems, syncOps } from "@/db/schema";
import { AppError } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { logActivity } from "./activity";
import { updateChecklistItem } from "./checklist";
import { assertEditable, changeEventStatus, getEvent } from "./events";
import { setItemStatus, assertRunsTheShow } from "./programItems";


/**
 * Applies operations recorded by coordinator apps (possibly offline).
 * See packages/shared/src/offline.ts for the conflict policy. Each op is
 * applied once (opId), in the order the coordinator performed them, with the
 * time they performed them.
 */

const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

type Outcome = { status: SyncResultStatus; message: string | null };

/** Local time of the coordinator's tablet when known (falls back to UTC). */
function formatAt(d: Date, timeZone?: string): string {
  try {
    if (timeZone) {
      return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);
    }
  } catch {
    /* unknown time zone */
  }
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export async function applySyncOps(db: Db, user: SessionUser, ops: SyncOp[], timeZone?: string): Promise<SyncOpResult[]> {
  const ids = ops.map((o) => o.opId);
  const seen = new Map(
    (await db.select({ opId: syncOps.opId, result: syncOps.result, message: syncOps.message }).from(syncOps).where(inArray(syncOps.opId, ids))).map(
      (r) => [r.opId, r],
    ),
  );
  const results = new Map<string, SyncOpResult>();
  const fresh: SyncOp[] = [];
  for (const op of ops) {
    if (results.has(op.opId)) continue; // repeated within the same batch
    const prior = seen.get(op.opId);
    if (prior) results.set(op.opId, { opId: op.opId, status: "duplicate", message: `Already processed (${prior.result})` });
    else {
      results.set(op.opId, { opId: op.opId, status: "rejected", message: "not processed" });
      fresh.push(op);
    }
  }

  // The order the coordinator acted in.
  fresh.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  for (const op of fresh) {
    const now = Date.now();
    const occurred = new Date(op.occurredAt);
    // A tablet clock far in the future must not produce future timestamps.
    const at = occurred.getTime() > now + MAX_FUTURE_SKEW_MS ? new Date(now) : occurred;
    let outcome: Outcome;
    try {
      outcome = await applyOne(db, user, op, at, timeZone);
    } catch (err) {
      if (err instanceof AppError) {
        outcome = { status: "rejected", message: err.status === 404 ? `${err.message} — it was deleted` : err.message };
      } else {
        throw err;
      }
    }
    const { opId, kind, occurredAt: _o, eventId, ...payload } = op;
    await db
      .insert(syncOps)
      .values({ opId, userId: user.id, eventId, kind, payload, occurredAt: at, result: outcome.status, message: outcome.message })
      .onConflictDoNothing()
      .catch(() => {}); // event deleted meanwhile: nothing to attach the record to
    results.set(op.opId, { opId, ...outcome });
  }
  return ops.filter((o, i) => ops.findIndex((x) => x.opId === o.opId) === i).map((o) => results.get(o.opId)!);
}

async function applyOne(db: Db, user: SessionUser, op: SyncOp, at: Date, timeZone?: string): Promise<Outcome> {
  const offline = { offline: true, occurredAt: at.toISOString() };
  switch (op.kind) {
    case "item.status": {
      assertRunsTheShow(user);
      const event = await getEvent(db, op.eventId);
      assertEditable(event);
      const [item] = await db.select().from(programItems).where(and(eq(programItems.id, op.itemId), eq(programItems.eventId, op.eventId)));
      if (!item) throw new AppError(404, "not_found", "Program item not found");
      if (item.statusChangedAt && item.statusChangedAt > at) {
        return { status: "superseded", message: `“${item.title}” was changed later by someone else (now ${ITEM_STATUS_LABELS[item.status]})` };
      }
      if (item.status === op.status) return { status: "applied", message: `“${item.title}” was already ${ITEM_STATUS_LABELS[item.status]}` };
      await setItemStatus(db, user, op.eventId, op.itemId, { status: op.status, completePrevious: op.completePrevious }, at, offline);
      return { status: "applied", message: null };
    }
    case "event.status": {
      const event = await getEvent(db, op.eventId);
      if (event.statusChangedAt && event.statusChangedAt > at) {
        return { status: "superseded", message: `The event status was changed later by someone else (now ${EVENT_STATUS_LABELS[event.status]})` };
      }
      if (event.status === op.status) return { status: "applied", message: `The event was already ${EVENT_STATUS_LABELS[event.status]}` };
      await changeEventStatus(db, user, op.eventId, op.status, at, offline);
      return { status: "applied", message: null };
    }
    case "checklist.done": {
      assertEditable(await getEvent(db, op.eventId));
      const [c] = await db
        .select()
        .from(checklistItems)
        .where(and(eq(checklistItems.id, op.checklistItemId), eq(checklistItems.eventId, op.eventId)));
      if (!c) throw new AppError(404, "not_found", "Checklist item not found");
      if (c.doneChangedAt && c.doneChangedAt > at) {
        return { status: "superseded", message: `“${c.title}” was ${c.done ? "ticked" : "unticked"} later by someone else` };
      }
      if (c.done === op.done) return { status: "applied", message: null };
      await updateChecklistItem(db, user, op.eventId, op.checklistItemId, { done: op.done }, at, offline);
      return { status: "applied", message: null };
    }
    case "item.remarks": {
      assertEditable(await getEvent(db, op.eventId));
      const [item] = await db.select().from(programItems).where(and(eq(programItems.id, op.itemId), eq(programItems.eventId, op.eventId)));
      if (!item) throw new AppError(404, "not_found", "Program item not found");
      const r = resolveRemarks(item.remarks, op.baseValue, op.value, `Offline note by ${user.name}, ${formatAt(at, timeZone)}`);
      if (r.value !== item.remarks) {
        await db
          .update(programItems)
          .set({ remarks: r.value, version: sql`${programItems.version} + 1`, updatedAt: new Date() })
          .where(eq(programItems.id, item.id));
        await logActivity(db, op.eventId, user.id, "item.updated", { itemId: item.id, title: item.title, fields: ["remarks"], ...offline, merged: r.status === "merged" });
      }
      return { status: r.status, message: r.message };
    }
    case "event.remarks": {
      const event = await getEvent(db, op.eventId);
      assertEditable(event);
      const r = resolveRemarks(event.remarks, op.baseValue, op.value, `Offline note by ${user.name}, ${formatAt(at, timeZone)}`);
      if (r.value !== event.remarks) {
        await db.update(events).set({ remarks: r.value, version: sql`${events.version} + 1`, updatedAt: new Date() }).where(eq(events.id, event.id));
        await logActivity(db, op.eventId, user.id, "event.updated", { fields: ["remarks"], ...offline, merged: r.status === "merged" });
      }
      return { status: r.status, message: r.message };
    }
  }
}

/** Remarks are never lost: concurrent edits are kept side by side. */
function resolveRemarks(current: string | null, base: string | null, incoming: string | null, note: string) {
  const norm = (v: string | null) => (v ?? "").trim() || null;
  const value = norm(incoming);
  if (norm(current) === norm(base) || norm(current) === value) return { status: "applied" as const, value, message: null };
  const merged = mergeRemarks(current, value, note);
  return {
    status: "merged" as const,
    value: merged,
    message: value
      ? "Someone else edited these remarks meanwhile — both texts were kept"
      : "Not cleared: someone else edited these remarks meanwhile",
  };
}
