"use client";

import { TopbarActions } from "@/components/AppShell";
import { useEffect, useState } from "react";
import { ListChecks, Plus, X } from "lucide-react";
import { confirmDialog } from "@/components/ui";
import { CHECKLIST_SECTION_LABELS, CHECKLIST_SECTIONS, type ChecklistSection } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { syncEngine } from "@/lib/offline/sync";
import { fmtTime } from "@/lib/format";
import type { ChecklistRow } from "@/lib/types";

export function ChecklistPanel({
  eventId,
  items,
  readOnly,
  offline,
  onError,
}: {
  eventId: string;
  items: ChecklistRow[];
  readOnly: boolean;
  offline: boolean;
  onError: (m: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [section, setSection] = useState<ChecklistSection>("before");
  const [busy, setBusy] = useState<string | null>(null);
  // Ticks are offline-capable operations (outbox → projection → sync). The local
  // override makes the box respond instantly until the projection catches up.
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  const isDone = (i: ChecklistRow) => optimistic[i.id] ?? i.done;
  useEffect(() => {
    setOptimistic((o) => {
      const next = { ...o };
      for (const i of items) if (next[i.id] === i.done) delete next[i.id];
      return Object.keys(next).length === Object.keys(o).length ? o : next;
    });
  }, [items]);

  async function toggle(i: ChecklistRow, done: boolean) {
    setOptimistic((o) => ({ ...o, [i.id]: done }));
    try {
      await syncEngine.submit({ kind: "checklist.done", eventId, checklistItemId: i.id, done });
    } catch (err) {
      setOptimistic(({ [i.id]: _drop, ...rest }) => rest);
      onError(errorMessage(err));
    }
  }

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
      syncEngine.bump();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const done = items.filter(isDone).length;

  return (
    <div className="stack-lg" style={{ maxWidth: 840 }}>
      <div className="spread">
        {items.length ? (
          <div className="row grow" style={{ maxWidth: 360 }}>
            <span className="small strong">
              {done} of {items.length} done
            </span>
            <div className="progress ok grow">
              <div style={{ width: `${(done / items.length) * 100}%` }} />
            </div>
          </div>
        ) : (
          <span className="muted">No checklist yet. Start from the standard list or add your own items.</span>
        )}
        {!readOnly && !offline && (
          <TopbarActions>
            <button className="btn-primary" disabled={busy !== null} onClick={() => run("defaults", () => api(`/api/events/${eventId}/checklist/defaults`, { method: "POST" }))}>
              <Plus />
              Add starter checklist
            </button>
          </TopbarActions>
        )}
      </div>

      {CHECKLIST_SECTIONS.map((sec) => {
        const rows = items.filter((i) => i.section === sec);
        if (!rows.length) return null;
        return (
          <div key={sec} className="card check-section">
            <h3>
              <ListChecks className="card-title-icon" />
              {CHECKLIST_SECTION_LABELS[sec]}
              <span className="tab-count">
                {rows.filter(isDone).length}/{rows.length}
              </span>
            </h3>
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
                  {i.done && (
                    <div className="muted small">
                      {i.doneByName ?? "Someone"} · {i.doneAt ? fmtTime(i.doneAt) : ""}
                    </div>
                  )}
                </div>
                {!readOnly && !offline && (
                  <button
                    className="btn-sm btn-ghost btn-icon remove"
                    aria-label={`Remove ${i.title}`}
                    onClick={async () => {
                      if (await confirmDialog({ title: `Remove “${i.title}”?`, confirmLabel: "Remove", danger: true }))
                        void run(i.id, () => api(`/api/events/${eventId}/checklist/${i.id}`, { method: "DELETE" }));
                    }}
                  >
                    <X />
                  </button>
                )}
              </div>
            ))}
          </div>
        );
      })}

      {!readOnly && !offline && (
        <form
          className="card add-row"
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
            <Plus />
            Add
          </button>
        </form>
      )}
    </div>
  );
}
