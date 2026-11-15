"use client";

import { ITEM_STATUS_LABELS } from "@resonance/shared";
import { fmtDelta, fmtTime } from "@/lib/format";
import type { ReportDay, ReportSummary } from "@/lib/report";

const delta = (m: number | null) => (m === null ? "—" : m === 0 ? "On time" : fmtDelta(m));
const deltaCls = (m: number | null) => (m === null || m === 0 ? "" : m > 0 ? "late" : "early");

export const dayLabel = (d: ReportDay, total: number) =>
  `${total > 1 ? `Day ${d.number} · ` : ""}${d.date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" })}`;

/** Headline figures for the whole event. */
export function SummaryTiles({ s }: { s: ReportSummary }) {
  const tiles: [string, string, string?][] = [
    ["Items run", `${s.completed}/${s.total - s.skipped}`, s.skipped ? `${s.skipped} skipped` : s.notRun ? `${s.notRun} not run` : undefined],
    ["Start", s.startDelay === null ? "—" : s.startDelay === 0 ? "On time" : s.startDelay > 0 ? `${s.startDelay} min late` : `${-s.startDelay} min early`, "First item vs plan"],
    ["Overall", s.overrun === null ? "—" : s.overrun === 0 ? "On schedule" : s.overrun > 0 ? `${s.overrun} min over` : `${-s.overrun} min under`, "Program end vs plan"],
    ["On time", s.onTimePercent === null ? "—" : `${s.onTimePercent}%`, "Items started within 5 min"],
    ["Checklist", s.checklistTotal ? `${s.checklistDone}/${s.checklistTotal}` : "—", s.checklistTotal ? `${Math.round((s.checklistDone / s.checklistTotal) * 100)}% done` : "No checklist"],
  ];
  return (
    <div className="report-tiles">
      {tiles.map(([k, v, sub]) => (
        <div key={k} className="stat">
          <div className="k">{k}</div>
          <div className={`v ${k === "Start" ? deltaCls(s.startDelay) : k === "Overall" ? deltaCls(s.overrun) : ""}`}>{v}</div>
          {sub && <div className="sub">{sub}</div>}
        </div>
      ))}
    </div>
  );
}

/** Planned vs actual for one day of the program. */
export function DayTable({ day }: { day: ReportDay }) {
  return (
    <div className="report-table">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Planned</th>
            <th>Actual</th>
            <th>Start</th>
            <th>Length</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {day.items.map(({ item, t }) => (
            <tr key={item.id}>
              <td>
                <div className="cell-strong">{item.title}</div>
                {item.remarks && <div className="muted xsmall report-remark">{item.remarks}</div>}
              </td>
              <td className="mono nowrap">
                {fmtTime(t.plannedStart)}–{fmtTime(t.plannedEnd)}
              </td>
              <td className="mono nowrap">{item.actualStart ? `${fmtTime(item.actualStart)}–${item.actualEnd ? fmtTime(item.actualEnd) : "…"}` : "—"}</td>
              <td className={`mono nowrap ${deltaCls(t.startVarianceMinutes)}`}>{delta(t.startVarianceMinutes)}</td>
              <td className={`mono nowrap ${deltaCls(t.durationVarianceMinutes)}`}>{delta(t.durationVarianceMinutes)}</td>
              <td>
                <span className={`badge s-${item.status}`}>{ITEM_STATUS_LABELS[item.status]}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One line under a day heading: planned window, actual window, counts. */
export function DayFacts({ day }: { day: ReportDay }) {
  return (
    <div className="meta">
      <span>
        Planned {fmtTime(day.plannedStart)}–{fmtTime(day.plannedEnd)}
      </span>
      {day.actualStart && (
        <span>
          Ran {fmtTime(day.actualStart)}–{day.actualEnd ? fmtTime(day.actualEnd) : "…"}
        </span>
      )}
      <span>
        {day.completed}/{day.items.length - day.skipped} items run{day.skipped ? ` · ${day.skipped} skipped` : ""}
      </span>
    </div>
  );
}
