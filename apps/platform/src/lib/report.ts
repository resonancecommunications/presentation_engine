import { computeTimeline, type TimelineItemResult } from "@resonance/shared";
import type { ChecklistRow, ItemRow } from "./types";

/**
 * Event report figures, computed from the program the same way the Live tab
 * does (shared timeline). Days are calendar days in this browser's time zone,
 * which is the venue's when the report is written at or for the event.
 */

export interface ReportItem {
  item: ItemRow;
  t: TimelineItemResult;
}

export interface ReportDay {
  /** "YYYY-MM-DD" (local). */
  key: string;
  /** 1-based. */
  number: number;
  date: Date;
  items: ReportItem[];
  /** Every item of the day is completed or skipped. */
  complete: boolean;
  completed: number;
  skipped: number;
  plannedStart: number;
  plannedEnd: number;
  actualStart: number | null;
  actualEnd: number | null;
}

export interface ReportSummary {
  total: number;
  completed: number;
  skipped: number;
  notRun: number;
  /** Minutes the first item started late (negative = early); null before anything ran. */
  startDelay: number | null;
  /** Minutes the program ran (or is expected to run) past its planned end. */
  overrun: number | null;
  /** Share of started items that began within ON_TIME_MINUTES of the plan. */
  onTimePercent: number | null;
  checklistDone: number;
  checklistTotal: number;
  /** Every item completed or skipped. */
  complete: boolean;
}

export const ON_TIME_MINUTES = 5;

const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (value: string | number | Date) => {
  const d = new Date(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const finished = (s: ItemRow["status"]) => s === "completed" || s === "skipped";

export function buildReport(items: ItemRow[], checklist: ChecklistRow[], now: number = Date.now()) {
  const timeline = computeTimeline(items, now);
  const byId = new Map(timeline.items.map((t) => [t.id, t]));
  const rows: ReportItem[] = items.map((item) => ({ item, t: byId.get(item.id)! })).filter((r) => r.t);

  const dayMap = new Map<string, ReportItem[]>();
  for (const r of rows) {
    const k = dayKey(r.item.plannedStart);
    dayMap.set(k, [...(dayMap.get(k) ?? []), r]);
  }
  const days: ReportDay[] = [...dayMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, list], i) => {
      const starts = list.map((r) => (r.item.actualStart ? Date.parse(r.item.actualStart) : null)).filter((v): v is number => v !== null);
      const ends = list.map((r) => (r.item.actualEnd ? Date.parse(r.item.actualEnd) : null)).filter((v): v is number => v !== null);
      return {
        key,
        number: i + 1,
        date: new Date(`${key}T12:00:00`),
        items: list,
        complete: list.every((r) => finished(r.item.status)),
        completed: list.filter((r) => r.item.status === "completed").length,
        skipped: list.filter((r) => r.item.status === "skipped").length,
        plannedStart: Math.min(...list.map((r) => r.t.plannedStart)),
        plannedEnd: Math.max(...list.map((r) => r.t.plannedEnd)),
        actualStart: starts.length ? Math.min(...starts) : null,
        actualEnd: ends.length ? Math.max(...ends) : null,
      };
    });

  const started = rows.filter((r) => r.t.startVarianceMinutes !== null);
  const first = [...started].sort((a, b) => a.t.plannedStart - b.t.plannedStart)[0];
  const summary: ReportSummary = {
    total: rows.length,
    completed: rows.filter((r) => r.item.status === "completed").length,
    skipped: rows.filter((r) => r.item.status === "skipped").length,
    notRun: rows.filter((r) => !finished(r.item.status) && r.item.status !== "in_progress").length,
    startDelay: first ? first.t.startVarianceMinutes : null,
    overrun: timeline.projectedEnd !== null && timeline.plannedEnd !== null && started.length ? Math.round((timeline.projectedEnd - timeline.plannedEnd) / 60_000) : null,
    onTimePercent: started.length ? Math.round((started.filter((r) => Math.abs(r.t.startVarianceMinutes!) <= ON_TIME_MINUTES).length / started.length) * 100) : null,
    checklistDone: checklist.filter((c) => c.done).length,
    checklistTotal: checklist.length,
    complete: rows.length > 0 && rows.every((r) => finished(r.item.status)),
  };
  return { days, summary, timeline };
}

export interface ReportNote {
  day: string;
  body: string;
  updatedAt: string;
  updatedByName: string | null;
}

export interface ReportPhoto {
  id: string;
  day: string;
  caption: string | null;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  uploadedByName: string | null;
}

export interface ReportData {
  notes: ReportNote[];
  photos: ReportPhoto[];
}

export const photoUrl = (eventId: string, photoId: string) => `/api/events/${eventId}/report/photos/${photoId}`;
