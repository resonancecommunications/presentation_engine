"use client";

import type { TimelineSummary } from "@resonance/shared";
import { fmtDelta, fmtTime } from "@/lib/format";
import type { ItemRow } from "@/lib/types";

/**
 * Planned vs actual/projected program timeline. Each row: the planned slot
 * (thin outline) and what actually happened or is now expected (solid =
 * done/running, dashed = projected), with a live "now" line.
 */
export function Timeline({
  items,
  timeline,
  now,
  onSelect,
}: {
  items: ItemRow[];
  timeline: TimelineSummary;
  now: number;
  onSelect?: (itemId: string) => void;
}) {
  const results = timeline.items.filter((t) => t.status !== "skipped");
  if (!results.length) return <div className="muted small">Add program items to see the timeline.</div>;
  const starts = results.flatMap((t) => [t.plannedStart, t.projectedStart ?? t.plannedStart]);
  const ends = results.flatMap((t) => [t.plannedEnd, t.projectedEnd ?? t.plannedEnd]);
  const min = Math.min(...starts);
  const max = Math.max(...ends, min + 60_000);
  const span = max - min;
  const pct = (t: number) => `${((t - min) / span) * 100}%`;
  const width = (a: number, b: number) => `${Math.max(0.6, ((b - a) / span) * 100)}%`;
  const showNow = now >= min && now <= max;
  const byId = new Map(items.map((i) => [i.id, i]));

  return (
    <div className="stack-sm">
      <div className="tl-axis">
        <div />
        <div>
          <span>{fmtTime(min)}</span>
          <span>{fmtTime(min + span / 2)}</span>
          <span>{fmtTime(max)}</span>
        </div>
      </div>
      <div className="tl">
        {results.map((t) => {
          const item = byId.get(t.id);
          const delay = t.projectedDelayMinutes ?? t.startVarianceMinutes ?? 0;
          const projStart = t.projectedStart ?? t.plannedStart;
          const projEnd = t.projectedEnd ?? t.plannedEnd;
          return (
            <div
              key={t.id}
              className="tl-row"
              onClick={() => onSelect?.(t.id)}
              title={`${item?.title ?? ""}: planned ${fmtTime(t.plannedStart)}–${fmtTime(t.plannedEnd)}, ${t.status === "completed" ? "ran" : "expected"} ${fmtTime(projStart)}–${fmtTime(projEnd)}${delay ? ` (${fmtDelta(delay)})` : ""}`}
            >
              <div className={`tl-label ${timeline.currentItemId === t.id ? "cur" : ""}`}>{item?.title}</div>
              <div className="tl-track">
                <div className="tl-plan" style={{ left: pct(t.plannedStart), width: width(t.plannedStart, t.plannedEnd) }} />
                <div
                  className={`tl-act st-${t.status} ${delay > 0 ? "late" : "on-time"}`}
                  style={{ left: pct(projStart), width: width(projStart, projEnd) }}
                />
                {showNow && <div className="tl-now" style={{ left: pct(now) }} />}
              </div>
            </div>
          );
        })}
      </div>
      <div className="tl-legend" style={{ marginTop: 6 }}>
        <span>
          <i style={{ border: "1px solid var(--border-strong)", background: "var(--surface)" }} /> Planned
        </span>
        <span>
          <i style={{ background: "var(--ok)" }} /> Done
        </span>
        <span>
          <i style={{ background: "var(--live)" }} /> Running
        </span>
        <span>
          <i style={{ border: "1.5px dashed var(--warn)" }} /> Expected (late)
        </span>
        <span>
          <i style={{ width: 2, height: 12, background: "var(--live)" }} /> Now
        </span>
      </div>
    </div>
  );
}
