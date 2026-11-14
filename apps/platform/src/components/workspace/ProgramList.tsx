"use client";

import { useState } from "react";
import {
  ITEM_STATUS_LABELS,
  type ItemStatus,
  type TimelineItemResult,
  type TimelineSummary,
} from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtDelta, fmtDuration, fmtTime, fromLocalInput, toLocalInput } from "@/lib/format";
import { FILE_CATEGORY_LABELS } from "@resonance/shared";
import { syncEngine } from "@/lib/offline/sync";
import { RemarksEditor } from "@/components/RemarksEditor";
import type { FileRow, ItemRow } from "@/lib/types";

interface Props {
  eventId: string;
  items: ItemRow[];
  files: FileRow[];
  timeline: TimelineSummary;
  readOnly: boolean;
  /** Platform unreachable: status and remarks still work; schedule structure is locked. */
  offline: boolean;
  defaultStart: string;
  onChanged: () => Promise<void>;
  onError: (msg: string) => void;
}

export function ProgramList({ eventId, items, files, timeline, readOnly, offline, defaultStart, onChanged, onError }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const byId = new Map(timeline.items.map((t) => [t.id, t]));

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusyId(id);
    try {
      await fn();
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
      await onChanged();
    } finally {
      setBusyId(null);
    }
  }

  // Offline-capable: recorded with the tap time, shown at once, synced when possible.
  const setStatus = async (item: ItemRow, status: ItemStatus) => {
    try {
      await syncEngine.submit({ kind: "item.status", eventId, itemId: item.id, status });
    } catch (err) {
      onError(errorMessage(err));
    }
  };

  const move = (index: number, dir: -1 | 1) => {
    const ids = items.map((i) => i.id);
    const j = index + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    return run(items[index]!.id, () => api(`/api/events/${eventId}/items/order`, { method: "PUT", body: { itemIds: ids } }));
  };

  const lastItem = items.at(-1);
  const nextDefaultStart = lastItem
    ? toLocalInput(new Date(lastItem.plannedStart).getTime() + lastItem.durationMinutes * 60_000)
    : defaultStart;

  return (
    <div className="stack">
      {items.length === 0 && <div className="card muted">No program items yet. Add the first one below.</div>}
      {items.map((item, index) => (
        <ItemCard
          key={item.id}
          eventId={eventId}
          item={item}
          files={files}
          t={byId.get(item.id)}
          isNext={timeline.nextItemId === item.id}
          busy={busyId === item.id}
          readOnly={readOnly}
          offline={offline}
          canUp={index > 0}
          canDown={index < items.length - 1}
          onMove={(dir) => move(index, dir)}
          onStatus={(s) => setStatus(item, s)}
          onSaved={onChanged}
          onError={onError}
        />
      ))}
      {!readOnly && !offline && <AddItemForm eventId={eventId} defaultStart={nextDefaultStart} onAdded={onChanged} />}
    </div>
  );
}

function ItemCard({
  eventId,
  item,
  files,
  t,
  isNext,
  busy,
  readOnly,
  offline,
  canUp,
  canDown,
  onMove,
  onStatus,
  onSaved,
  onError,
}: {
  eventId: string;
  item: ItemRow;
  files: FileRow[];
  t: TimelineItemResult | undefined;
  isNext: boolean;
  busy: boolean;
  readOnly: boolean;
  offline: boolean;
  canUp: boolean;
  canDown: boolean;
  onMove: (dir: -1 | 1) => void;
  onStatus: (s: ItemStatus) => void;
  onSaved: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const s = item.status;

  const actions: { label: string; to: ItemStatus; cls: string }[] = [];
  if (s === "pending" || s === "delayed" || s === "skipped") actions.push({ label: "▶ Start", to: "in_progress", cls: "btn-primary" });
  if (s === "in_progress") actions.push({ label: "✓ Complete", to: "completed", cls: "btn-ok" });
  if (s === "pending") actions.push({ label: "Delay", to: "delayed", cls: "btn-warn" });
  if (s === "pending" || s === "delayed" || s === "in_progress") actions.push({ label: "Skip", to: "skipped", cls: "btn-ghost" });
  if (s === "completed") actions.push({ label: "Reopen", to: "in_progress", cls: "btn-ghost" });
  if (s !== "pending" && s !== "delayed") actions.push({ label: "Reset", to: "pending", cls: "btn-ghost" });

  return (
    <div className={`card item st-${s} ${isNext ? "is-next" : ""}`}>
      <div className="item-head">
        <div className="item-time">
          <div className="planned">{fmtTime(item.plannedStart)}</div>
          <div className="muted small">{fmtDuration(item.durationMinutes)}</div>
        </div>
        <div className="stack" style={{ gap: 4 }}>
          <div className="row" style={{ gap: 8 }}>
            <span className="item-title">{item.title}</span>
            <span className={`badge s-${s}`}>{ITEM_STATUS_LABELS[s]}</span>
            {isNext && <span className="badge s-ready">Next</span>}
          </div>
          <TimingLine item={item} t={t} />
          {item.fileIds.length > 0 && (
            <div className="row" style={{ gap: 6 }}>
              {item.fileIds.map((fid) => {
                const f = files.find((x) => x.id === fid);
                return f ? (
                  <span key={fid} className="chip" title={`${FILE_CATEGORY_LABELS[f.category]} · v${f.currentVersion}`}>
                    {f.displayName}
                  </span>
                ) : null;
              })}
            </div>
          )}
          {item.description && <div className="small">{item.description}</div>}
          {item.remarks && <div className="small notice">Remarks: {item.remarks}</div>}
        </div>
        {!readOnly && (
          <div className="item-actions">
            {actions.map((a) => (
              <button key={a.label} className={`btn-sm ${a.cls}`} disabled={busy} onClick={() => onStatus(a.to)}>
                {a.label}
              </button>
            ))}
            {!offline && (
              <>
                <button className="btn-sm btn-ghost" disabled={busy || !canUp} onClick={() => onMove(-1)} aria-label="Move up">
                  ↑
                </button>
                <button className="btn-sm btn-ghost" disabled={busy || !canDown} onClick={() => onMove(1)} aria-label="Move down">
                  ↓
                </button>
              </>
            )}
            <button className="btn-sm btn-ghost" onClick={() => setEditing((e) => !e)}>
              {editing ? "Close" : offline ? "Remarks" : "Edit"}
            </button>
          </div>
        )}
      </div>
      {editing && offline && (
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
          <RemarksEditor eventId={eventId} itemId={item.id} value={item.remarks} label="Coordinator remarks" onError={onError} />
        </div>
      )}
      {editing && !offline && (
        <ItemEditor
          eventId={eventId}
          item={item}
          files={files}
          onDone={async () => {
            setEditing(false);
            await onSaved();
          }}
          onError={onError}
        />
      )}
    </div>
  );
}

function TimingLine({ item, t }: { item: ItemRow; t: TimelineItemResult | undefined }) {
  if (!t) return null;
  const parts: React.ReactNode[] = [];
  const cls = (m: number | null) => (m === null || m === 0 ? "" : m > 0 ? "late" : "early");

  if (item.status === "completed") {
    parts.push(
      <span key="a">
        Ran {fmtTime(item.actualStart)}–{fmtTime(item.actualEnd)}
      </span>,
    );
    if (t.startVarianceMinutes !== null)
      parts.push(<span key="s" className={cls(t.startVarianceMinutes)}>start {fmtDelta(t.startVarianceMinutes)}</span>);
    if (t.durationVarianceMinutes !== null)
      parts.push(<span key="d" className={cls(t.durationVarianceMinutes)}>duration {fmtDelta(t.durationVarianceMinutes)}</span>);
  } else if (item.status === "in_progress") {
    parts.push(<span key="a">Started {fmtTime(item.actualStart)}</span>);
    if (t.startVarianceMinutes !== null)
      parts.push(<span key="s" className={cls(t.startVarianceMinutes)}>{fmtDelta(t.startVarianceMinutes)}</span>);
    parts.push(
      <span key="e" className={t.isOverrunning ? "late" : ""}>
        {t.isOverrunning ? "Overrunning" : `ends ~${fmtTime(t.projectedEnd)}`}
      </span>,
    );
  } else if (item.status === "pending" || item.status === "delayed") {
    if (t.projectedDelayMinutes) {
      parts.push(
        <span key="p" className={cls(t.projectedDelayMinutes)}>
          Expected {fmtTime(t.projectedStart)} ({fmtDelta(t.projectedDelayMinutes)})
        </span>,
      );
    }
  }
  if (parts.length === 0) return null;
  return (
    <div className="row small muted mono" style={{ gap: 10 }}>
      {parts}
    </div>
  );
}

function ItemEditor({
  eventId,
  item,
  files,
  onDone,
  onError,
}: {
  eventId: string;
  item: ItemRow;
  files: FileRow[];
  onDone: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [v, setV] = useState({
    title: item.title,
    plannedStart: toLocalInput(item.plannedStart),
    durationMinutes: String(item.durationMinutes),
    description: item.description ?? "",
    remarks: item.remarks ?? "",
    actualStart: toLocalInput(item.actualStart),
    actualEnd: toLocalInput(item.actualEnd),
  });
  const [assigned, setAssigned] = useState<string[]>(item.fileIds);
  const [busy, setBusy] = useState(false);
  const toggleFile = (id: string) =>
    setAssigned((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]));
  const moveFile = (id: string, dir: -1 | 1) =>
    setAssigned((a) => {
      const i = a.indexOf(id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= a.length) return a;
      const next = [...a];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setV((p) => ({ ...p, [k]: e.target.value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/events/${eventId}/items/${item.id}`, {
        method: "PATCH",
        body: {
          title: v.title,
          plannedStart: fromLocalInput(v.plannedStart),
          durationMinutes: Number(v.durationMinutes),
          description: v.description,
          remarks: v.remarks,
          actualStart: fromLocalInput(v.actualStart),
          actualEnd: fromLocalInput(v.actualEnd),
          version: item.version,
        },
      });
      if (assigned.join() !== item.fileIds.join()) {
        await api(`/api/events/${eventId}/items/${item.id}/files`, { method: "PUT", body: { fileIds: assigned } });
      }
      await onDone();
    } catch (err) {
      onError(errorMessage(err));
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm(`Delete "${item.title}" from the program?`)) return;
    setBusy(true);
    try {
      await api(`/api/events/${eventId}/items/${item.id}`, { method: "DELETE" });
      await onDone();
    } catch (err) {
      onError(errorMessage(err));
      setBusy(false);
    }
  }

  const started = item.status !== "pending" && item.status !== "delayed" && item.status !== "skipped";

  return (
    <form className="stack" style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }} onSubmit={save}>
      <fieldset disabled={busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <label>
          Title
          <input required maxLength={200} value={v.title} onChange={set("title")} />
        </label>
        <div className="grid-2">
          <label>
            Planned start
            <input type="datetime-local" required value={v.plannedStart} onChange={set("plannedStart")} />
          </label>
          <label>
            Duration (minutes)
            <input type="number" min={0} max={1440} required value={v.durationMinutes} onChange={set("durationMinutes")} />
          </label>
        </div>
        {started && (
          <div className="grid-2">
            <label>
              Actual start (correction)
              <input type="datetime-local" value={v.actualStart} onChange={set("actualStart")} />
            </label>
            <label>
              Actual end (correction)
              <input type="datetime-local" value={v.actualEnd} onChange={set("actualEnd")} />
            </label>
          </div>
        )}
        <label>
          Description
          <textarea maxLength={5000} value={v.description} onChange={set("description")} />
        </label>
        <label>
          Coordinator remarks
          <textarea maxLength={5000} value={v.remarks} onChange={set("remarks")} />
        </label>
        <div className="stack" style={{ gap: 6 }}>
          <span className="muted small">Files for this item (in presentation order)</span>
          {files.length === 0 && <span className="muted small">No files uploaded yet — use the Files tab.</span>}
          {assigned.map((id, i) => {
            const f = files.find((x) => x.id === id);
            if (!f) return null;
            return (
              <div key={id} className="row" style={{ gap: 6 }}>
                <span className="chip">{i + 1}. {f.displayName}</span>
                <button type="button" className="btn-sm btn-ghost" disabled={i === 0} onClick={() => moveFile(id, -1)} aria-label="Move file up">↑</button>
                <button type="button" className="btn-sm btn-ghost" disabled={i === assigned.length - 1} onClick={() => moveFile(id, 1)} aria-label="Move file down">↓</button>
                <button type="button" className="btn-sm btn-ghost" onClick={() => toggleFile(id)}>Remove</button>
              </div>
            );
          })}
          {files.some((f) => !assigned.includes(f.id)) && (
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) toggleFile(e.target.value);
              }}
              aria-label="Add a file"
            >
              <option value="">+ Add a file…</option>
              {files
                .filter((f) => !assigned.includes(f.id))
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.displayName} ({FILE_CATEGORY_LABELS[f.category]})
                  </option>
                ))}
            </select>
          )}
        </div>
        <div className="spread">
          <button className="btn-primary">{busy ? "Saving…" : "Save item"}</button>
          <button type="button" className="btn-danger" onClick={remove}>
            Delete item
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function AddItemForm({ eventId, defaultStart, onAdded }: { eventId: string; defaultStart: string; onAdded: () => Promise<void> }) {
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");
  const [duration, setDuration] = useState("15");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/events/${eventId}/items`, {
        body: {
          title,
          plannedStart: fromLocalInput(start || defaultStart),
          durationMinutes: Number(duration),
        },
      });
      setTitle("");
      setStart("");
      await onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={add}>
      <h3>Add program item</h3>
      {error && <div className="error">{error}</div>}
      <fieldset disabled={busy} className="row" style={{ border: 0, padding: 0, margin: 0, alignItems: "flex-end" }}>
        <label className="grow" style={{ minWidth: 200 }}>
          Title
          <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Opening remarks" />
        </label>
        <label>
          Planned start
          <input type="datetime-local" required value={start || defaultStart} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label style={{ width: 120 }}>
          Minutes
          <input type="number" min={0} max={1440} required value={duration} onChange={(e) => setDuration(e.target.value)} />
        </label>
        <button className="btn-primary">Add</button>
      </fieldset>
    </form>
  );
}
