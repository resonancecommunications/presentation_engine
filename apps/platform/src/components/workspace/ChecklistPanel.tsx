"use client";

import { useState } from "react";
import { CHECKLIST_SECTION_LABELS, CHECKLIST_SECTIONS, type ChecklistSection } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import type { ChecklistRow } from "@/lib/types";

export function ChecklistPanel({
  eventId,
  items,
  readOnly,
  onChanged,
  onError,
}: {
  eventId: string;
  items: ChecklistRow[];
  readOnly: boolean;
  onChanged: () => Promise<void>;
  onError: (m: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [section, setSection] = useState<ChecklistSection>("before");
  const [busy, setBusy] = useState<string | null>(null);
  // Optimistic ticks: the box responds instantly, even on a slow venue network.
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  const isDone = (i: ChecklistRow) => optimistic[i.id] ?? i.done;

  async function toggle(i: ChecklistRow, done: boolean) {
    setOptimistic((o) => ({ ...o, [i.id]: done }));
    try {
      await api(`/api/events/${eventId}/checklist/${i.id}`, { method: "PATCH", body: { done } });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setOptimistic(({ [i.id]: _drop, ...rest }) => rest);
    }
  }

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const done = items.filter(isDone).length;

  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <div className="spread">
        <span className="muted">
          {items.length ? `${done} of ${items.length} done` : "No checklist yet."}
        </span>
        {!readOnly && (
          <button
            className="btn-sm"
            disabled={busy !== null}
            onClick={() => run("defaults", () => api(`/api/events/${eventId}/checklist/defaults`, { method: "POST" }))}
          >
            + Add starter checklist
          </button>
        )}
      </div>

      {CHECKLIST_SECTIONS.map((sec) => {
        const rows = items.filter((i) => i.section === sec);
        if (!rows.length) return null;
        return (
          <div key={sec} className="card">
            <h3>{CHECKLIST_SECTION_LABELS[sec]}</h3>
            {rows.map((i) => (
              <div key={i.id} className={`check-row ${isDone(i) ? "done" : ""}`}>
                <input
                  type="checkbox"
                  checked={isDone(i)}
                  disabled={readOnly || busy === i.id}
                  onChange={(e) => void toggle(i, e.target.checked)}
                  aria-label={i.title}
                />
                <div className="grow">
                  <div className="title">{i.title}</div>
                  {i.done && isDone(i) && (
                    <div className="muted small">
                      {i.doneByName ?? "Someone"} · {i.doneAt ? fmtTime(i.doneAt) : ""}
                    </div>
                  )}
                </div>
                {!readOnly && (
                  <button
                    className="btn-sm btn-ghost"
                    aria-label={`Remove ${i.title}`}
                    onClick={() => confirm(`Remove "${i.title}"?`) && run(i.id, () => api(`/api/events/${eventId}/checklist/${i.id}`, { method: "DELETE" }))}
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
        );
      })}

      {!readOnly && (
        <form
          className="card row"
          style={{ alignItems: "flex-end" }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            void run("add", async () => {
              await api(`/api/events/${eventId}/checklist`, { body: { title, section } });
              setTitle("");
            });
          }}
        >
          <label className="grow" style={{ minWidth: 220 }}>
            New checklist item
            <input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Confirm lapel mics charged" />
          </label>
          <label>
            Section
            <select value={section} onChange={(e) => setSection(e.target.value as ChecklistSection)}>
              {CHECKLIST_SECTIONS.map((s) => (
                <option key={s} value={s}>
                  {CHECKLIST_SECTION_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <button className="btn-primary" disabled={busy !== null}>
            Add
          </button>
        </form>
      )}
    </div>
  );
}
