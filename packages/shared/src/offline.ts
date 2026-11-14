import { z } from "zod";
import { applyItemStatusTimes, canTransitionEvent, canTransitionItem, EVENT_STATUSES, ITEM_STATUSES, type EventStatus, type ItemStatus } from "./domain.ts";

/**
 * Offline operations ("ops") recorded by the coordinator app while the
 * platform may be unreachable, then synchronised.
 *
 * Every op has a client-generated `opId` (idempotency: re-sending is safe) and
 * `occurredAt`, the moment the coordinator actually acted. The server applies
 * ops in occurredAt order with these conflict rules:
 *  - item / event status, checklist ticks: last action wins — an op older than
 *    the latest change already recorded on the server is "superseded";
 *    a transition that is no longer valid is "rejected"
 *  - remarks: never lost — if the text changed on the server since the
 *    coordinator started editing (baseValue differs), both texts are kept
 *  - actual start / end times use occurredAt, not the time of synchronisation
 */

const opBase = {
  opId: z.string().min(8).max(64),
  occurredAt: z.iso.datetime({ offset: true }),
  eventId: z.uuid(),
};

export const syncOpSchema = z.discriminatedUnion("kind", [
  z.object({
    ...opBase,
    kind: z.literal("item.status"),
    itemId: z.uuid(),
    status: z.enum(ITEM_STATUSES),
    completePrevious: z.boolean().default(true),
  }),
  z.object({
    ...opBase,
    kind: z.literal("item.remarks"),
    itemId: z.uuid(),
    baseValue: z.string().max(5000).nullable(),
    value: z.string().max(5000).nullable(),
  }),
  z.object({
    ...opBase,
    kind: z.literal("event.remarks"),
    baseValue: z.string().max(10000).nullable(),
    value: z.string().max(10000).nullable(),
  }),
  z.object({ ...opBase, kind: z.literal("event.status"), status: z.enum(EVENT_STATUSES) }),
  z.object({ ...opBase, kind: z.literal("checklist.done"), checklistItemId: z.uuid(), done: z.boolean() }),
]);
export type SyncOp = z.infer<typeof syncOpSchema>;
export type SyncOpInput = z.input<typeof syncOpSchema>;

export const syncRequestSchema = z.object({
  ops: z.array(syncOpSchema).min(1).max(500),
  /** The tablet's IANA time zone, so merge notes show local time. */
  timeZone: z.string().max(64).optional(),
});

export const SYNC_RESULTS = ["applied", "duplicate", "superseded", "merged", "rejected"] as const;
export type SyncResultStatus = (typeof SYNC_RESULTS)[number];

export interface SyncOpResult {
  opId: string;
  status: SyncResultStatus;
  message: string | null;
}

/** Text kept when two people edited the same remark: nothing is lost. */
export function mergeRemarks(current: string | null, incoming: string | null, note: string): string | null {
  if (!incoming) return current;
  if (!current) return incoming;
  if (current.includes(incoming)) return current;
  return `${current}\n\n--- ${note} ---\n${incoming}`;
}

// ------------------------------------------------------------ local projection

/** The parts of a workspace an op can change (dates as ISO strings, as delivered by the API). */
export interface ProjectableWorkspace {
  event: { id: string; status: EventStatus; remarks: string | null; wentLiveAt: string | null; completedAt: string | null };
  items: { id: string; status: ItemStatus; actualStart: string | null; actualEnd: string | null; remarks: string | null }[];
  checklist: { id: string; done: boolean; doneAt: string | null }[];
}

/**
 * Applies pending ops to a last-known workspace so the coordinator sees their
 * offline changes immediately (the timeline recomputes from it). Ops that
 * would not apply locally are returned so the UI can flag them; the server
 * remains the authority when they sync.
 */
export function projectOps<W extends ProjectableWorkspace>(ws: W, ops: readonly SyncOp[]): { workspace: W; invalid: string[] } {
  const out = structuredClone(ws) as W;
  const invalid: string[] = [];
  const sorted = [...ops].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  const date = (s: string | null) => (s ? new Date(s) : null);

  for (const op of sorted) {
    if (op.eventId !== out.event.id) continue;
    const at = new Date(op.occurredAt);
    switch (op.kind) {
      case "item.status": {
        const item = out.items.find((i) => i.id === op.itemId);
        if (!item || (item.status !== op.status && !canTransitionItem(item.status, op.status))) {
          invalid.push(op.opId);
          break;
        }
        if (item.status === op.status) break;
        if (op.status === "in_progress" && op.completePrevious) {
          for (const other of out.items) {
            if (other.id !== item.id && other.status === "in_progress") {
              other.status = "completed";
              other.actualEnd = op.occurredAt;
            }
          }
        }
        const times = applyItemStatusTimes({ actualStart: date(item.actualStart), actualEnd: date(item.actualEnd) }, op.status, at);
        item.status = op.status;
        item.actualStart = iso(times.actualStart);
        item.actualEnd = iso(times.actualEnd);
        if (op.status === "in_progress" && out.event.status === "ready") {
          out.event.status = "live";
          out.event.wentLiveAt ??= op.occurredAt;
        }
        break;
      }
      case "item.remarks": {
        const item = out.items.find((i) => i.id === op.itemId);
        if (!item) invalid.push(op.opId);
        else item.remarks = op.value;
        break;
      }
      case "event.remarks":
        out.event.remarks = op.value;
        break;
      case "event.status": {
        if (out.event.status === op.status) break;
        if (!canTransitionEvent(out.event.status, op.status)) {
          invalid.push(op.opId);
          break;
        }
        out.event.status = op.status;
        if (op.status === "live") out.event.wentLiveAt ??= op.occurredAt;
        if (op.status === "completed") out.event.completedAt = op.occurredAt;
        break;
      }
      case "checklist.done": {
        const c = out.checklist.find((x) => x.id === op.checklistItemId);
        if (!c) invalid.push(op.opId);
        else {
          c.done = op.done;
          c.doneAt = op.done ? op.occurredAt : null;
        }
        break;
      }
    }
  }
  return { workspace: out, invalid };
}
