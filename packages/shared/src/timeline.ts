import type { ItemStatus } from "./domain.ts";

/**
 * Schedule timing calculation.
 *
 * Pure function used by the server (API responses) and the coordinator app
 * (live ticking clock without a round trip). All times are epoch milliseconds.
 *
 * Delay propagation model:
 *  - Completed items occupy [actualStart ?? plannedStart, actualEnd].
 *  - The in-progress item occupies [actualStart, max(actualStart + duration, now)].
 *  - Skipped items take no time and do not push later items.
 *  - Pending / delayed items are projected to start at the latest of:
 *    their planned start, the projected end of the previous item, and now.
 *  Projected delay = projected start - planned start.
 */

export interface TimelineItemInput {
  id: string;
  status: ItemStatus;
  plannedStart: Date | string | number;
  durationMinutes: number;
  actualStart: Date | string | number | null;
  actualEnd: Date | string | number | null;
}

export interface TimelineItemResult {
  id: string;
  status: ItemStatus;
  plannedStart: number;
  plannedEnd: number;
  projectedStart: number | null;
  projectedEnd: number | null;
  /** actualStart - plannedStart, in minutes (null if not started). */
  startVarianceMinutes: number | null;
  /** actualEnd - plannedEnd, in minutes (null if not finished). */
  endVarianceMinutes: number | null;
  /** actual duration in minutes - planned duration (null if not finished). */
  durationVarianceMinutes: number | null;
  /** projectedStart - plannedStart, in minutes, for items not yet started. */
  projectedDelayMinutes: number | null;
  /** In progress and past its planned duration. */
  isOverrunning: boolean;
  /** Not started although its planned start has passed. */
  isLate: boolean;
}

export interface TimelineSummary {
  items: TimelineItemResult[];
  currentItemId: string | null;
  nextItemId: string | null;
  /** Delay of the current item (or the next one if nothing runs), minutes; positive = behind. */
  currentDelayMinutes: number;
  plannedEnd: number | null;
  projectedEnd: number | null;
  totalCount: number;
  completedCount: number;
  skippedCount: number;
}

const MIN = 60_000;

function toMs(v: Date | string | number): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") return Date.parse(v);
  return v.getTime();
}

function toMsOrNull(v: Date | string | number | null): number | null {
  return v === null ? null : toMs(v);
}

const minutes = (ms: number) => Math.round(ms / MIN);

export function computeTimeline(
  items: readonly TimelineItemInput[],
  now: Date | number = Date.now(),
): TimelineSummary {
  const nowMs = typeof now === "number" ? now : now.getTime();
  const results: TimelineItemResult[] = [];
  let cursor: number | null = null;
  let currentItemId: string | null = null;
  let nextItemId: string | null = null;
  let completedCount = 0;
  let skippedCount = 0;
  let plannedEnd: number | null = null;

  for (const item of items) {
    const plannedStart = toMs(item.plannedStart);
    const durMs = item.durationMinutes * MIN;
    const itemPlannedEnd = plannedStart + durMs;
    const actualStart = toMsOrNull(item.actualStart);
    const actualEnd = toMsOrNull(item.actualEnd);
    plannedEnd = plannedEnd === null ? itemPlannedEnd : Math.max(plannedEnd, itemPlannedEnd);

    const r: TimelineItemResult = {
      id: item.id,
      status: item.status,
      plannedStart,
      plannedEnd: itemPlannedEnd,
      projectedStart: null,
      projectedEnd: null,
      startVarianceMinutes: actualStart === null ? null : minutes(actualStart - plannedStart),
      endVarianceMinutes: null,
      durationVarianceMinutes: null,
      projectedDelayMinutes: null,
      isOverrunning: false,
      isLate: false,
    };

    switch (item.status) {
      case "completed": {
        completedCount++;
        const start = actualStart ?? plannedStart;
        const end = actualEnd ?? Math.max(start, itemPlannedEnd);
        r.projectedStart = start;
        r.projectedEnd = end;
        if (actualEnd !== null) {
          r.endVarianceMinutes = minutes(actualEnd - itemPlannedEnd);
          if (actualStart !== null) {
            r.durationVarianceMinutes = minutes(actualEnd - actualStart - durMs);
          }
        }
        cursor = end;
        break;
      }
      case "in_progress": {
        if (currentItemId === null) currentItemId = item.id;
        const start = actualStart ?? plannedStart;
        r.projectedStart = start;
        r.projectedEnd = Math.max(start + durMs, nowMs);
        r.isOverrunning = nowMs > start + durMs;
        cursor = r.projectedEnd;
        break;
      }
      case "skipped": {
        skippedCount++;
        break;
      }
      case "pending":
      case "delayed": {
        if (nextItemId === null) nextItemId = item.id;
        const start = Math.max(plannedStart, cursor ?? plannedStart, nowMs);
        r.projectedStart = start;
        r.projectedEnd = start + durMs;
        r.projectedDelayMinutes = minutes(start - plannedStart);
        r.isLate = nowMs > plannedStart;
        cursor = r.projectedEnd;
        break;
      }
    }
    results.push(r);
  }

  // "Next" means the first not-started item after the current one, if any.
  if (currentItemId !== null) {
    const idx = results.findIndex((r) => r.id === currentItemId);
    const next = results
      .slice(idx + 1)
      .find((r) => r.status === "pending" || r.status === "delayed");
    nextItemId = next?.id ?? null;
  }

  let currentDelayMinutes = 0;
  const current = results.find((r) => r.id === currentItemId);
  const next = results.find((r) => r.id === nextItemId);
  if (current) {
    // Behind schedule by however late it started plus any overrun so far.
    currentDelayMinutes = Math.max(
      current.startVarianceMinutes ?? 0,
      minutes((current.projectedEnd ?? current.plannedEnd) - current.plannedEnd),
    );
  } else if (next) {
    currentDelayMinutes = next.projectedDelayMinutes ?? 0;
  }

  const projectedEnd = results.reduce<number | null>(
    (acc, r) => (r.projectedEnd === null ? acc : acc === null ? r.projectedEnd : Math.max(acc, r.projectedEnd)),
    null,
  );

  return {
    items: results,
    currentItemId,
    nextItemId,
    currentDelayMinutes,
    plannedEnd,
    projectedEnd,
    totalCount: items.length,
    completedCount,
    skippedCount,
  };
}
