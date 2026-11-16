"use client";

import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, CirclePause, Globe, ListOrdered, Paperclip, Pencil, Play, Plus, SkipForward, StickyNote, Trash2, Upload, X, AlertCircle } from "lucide-react";
import { ACCEPTED_EXTENSIONS } from "@resonance/shared";
import { confirmDialog, Menu } from "@/components/ui";
import { TopbarActions, useMe } from "@/components/AppShell";
import { uploadFile } from "@/lib/upload";
import { AddLinkDialog } from "./AddLinkDialog";
import { FileIcon } from "@/components/fileIcons";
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
  /** Show the "Add program item" card (the Program schedule page; not the live page). */
  canAdd?: boolean;
}

export function ProgramList({ eventId, items, files, timeline, readOnly, offline, defaultStart, onChanged, onError, canAdd = true }: Props) {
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

  const editable = canAdd && !readOnly && !offline;
  return (
    <div className="program">
      {editable && (
        <TopbarActions>
          <button
            className="btn-primary"
            onClick={() => {
              const input = document.getElementById("add-item-title") as HTMLInputElement | null;
              input?.scrollIntoView({ behavior: "smooth", block: "center" });
              input?.focus({ preventScroll: true });
            }}
          >
            <Plus />
            Add item
          </button>
        </TopbarActions>
      )}
      {items.length === 0 && (
        <div className="card empty">
          <ListOrdered />
          <strong>No program items yet</strong>
          <span>Add the first item below: a title, a start time and how long it runs.</span>
        </div>
      )}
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
          manageFiles={editable}
        />
      ))}
      {canAdd && !readOnly && !offline && <AddItemForm eventId={eventId} defaultStart={nextDefaultStart} onAdded={onChanged} />}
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
  manageFiles,
}: {
  manageFiles: boolean;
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
  // Start / complete / delay / skip are the coordinators' (administrators set the program up, they don't run it).
  const runsTheShow = useMe()?.role !== "admin";
  const [filesBusy, setFilesBusy] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);

  /** The item's files, in presentation order. */
  async function setFiles(fileIds: string[]) {
    setFilesBusy(true);
    try {
      await api(`/api/events/${eventId}/items/${item.id}/files`, { method: "PUT", body: { fileIds } });
      await onSaved();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setFilesBusy(false);
    }
  }

  /** Uploads a file to the event and adds it to this item. */
  async function uploadAndAdd(file: File) {
    setFilesBusy(true);
    try {
      const { file: uploaded } = await uploadFile<{ file: FileRow }>(`/api/events/${eventId}/files`, file).promise;
      await api(`/api/events/${eventId}/items/${item.id}/files`, { method: "PUT", body: { fileIds: [...item.fileIds, uploaded.id] } });
      await onSaved();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setFilesBusy(false);
    }
  }
  const s = item.status;

  const actions: { label: string; to: ItemStatus; cls: string; icon: React.ReactNode }[] = [];
  if (s === "pending" || s === "delayed" || s === "skipped") actions.push({ label: "Start", to: "in_progress", cls: "btn-primary", icon: <Play /> });
  if (s === "in_progress") actions.push({ label: "Complete", to: "completed", cls: "btn-ok", icon: <Check /> });
  if (s === "pending") actions.push({ label: "Delay", to: "delayed", cls: "btn-warn", icon: <CirclePause /> });
  if (s === "pending" || s === "delayed" || s === "in_progress") actions.push({ label: "Skip", to: "skipped", cls: "btn-ghost", icon: <SkipForward /> });

  return (
    <div className={`card item st-${s} ${isNext ? "is-next" : ""}`}>
      <div className="item-head">
        <div className="item-time">
          <div className="planned">{fmtTime(item.plannedStart)}</div>
          <div className="muted small">{fmtDuration(item.durationMinutes)}</div>
        </div>
        <div className="stack-sm" style={{ minWidth: 0 }}>
          <div className="row">
            <span className="item-title">{item.title}</span>
            <span className={`badge s-${s}`}>{ITEM_STATUS_LABELS[s]}</span>
            {isNext && <span className="badge s-ready">Next</span>}
          </div>
          <TimingLine item={item} t={t} />
          {(item.fileIds.length > 0 || manageFiles) && (
            <div className="row item-files" style={{ gap: 6 }}>
              {item.fileIds.map((fid) => {
                const f = files.find((x) => x.id === fid);
                return f ? (
                  <span key={fid} className="chip" title={`${FILE_CATEGORY_LABELS[f.category]} · v${f.currentVersion}`}>
                    <FileIcon category={f.category} />
                    {f.displayName}
                    {manageFiles && (
                      <button type="button" className="chip-remove" aria-label={`Remove ${f.displayName} from ${item.title}`} disabled={filesBusy} onClick={() => void setFiles(item.fileIds.filter((x) => x !== fid))}>
                        <X />
                      </button>
                    )}
                  </span>
                ) : null;
              })}
              {manageFiles && (
                <>
                  <Menu
                    label={`Add a file to ${item.title}`}
                    triggerClass="btn-sm btn-ghost add-file-btn"
                    trigger={
                      <>
                        <Paperclip />
                        {filesBusy ? "Adding…" : "Add file"}
                        <ChevronDown />
                      </>
                    }
                    items={[
                      ...files
                        .filter((f) => !item.fileIds.includes(f.id))
                        .map((f) => ({ label: f.displayName, icon: <FileIcon category={f.category} />, onSelect: () => void setFiles([...item.fileIds, f.id]) })),
                      { label: "Add web link…", icon: <Globe />, separated: files.some((f) => !item.fileIds.includes(f.id)), onSelect: () => setLinkOpen(true) },
                      { label: "Upload a file…", icon: <Upload />, onSelect: () => uploadRef.current?.click() },
                    ]}
                  />
                  <input
                    ref={uploadRef}
                    type="file"
                    hidden
                    accept={ACCEPTED_EXTENSIONS.join(",")}
                    aria-label={`Upload a file for ${item.title}`}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void uploadAndAdd(file);
                    }}
                  />
                  <AddLinkDialog eventId={eventId} open={linkOpen} onClose={() => setLinkOpen(false)} onAdded={(f) => setFiles([...item.fileIds, f.id])} />
                </>
              )}
            </div>
          )}
          {item.description && <div className="small text-2">{item.description}</div>}
          {item.remarks && (
            <div className="remark">
              <StickyNote />
              <span>{item.remarks}</span>
            </div>
          )}
        </div>
        {!readOnly && (
          <div className="item-actions">
            {runsTheShow && actions.map((a) => (
              <button key={a.label} className={`btn-sm ${a.cls}`} disabled={busy} onClick={() => onStatus(a.to)}>
                {a.icon}
                {a.label}
              </button>
            ))}
            {!offline && (
              <>
                <button className="btn-sm btn-ghost btn-icon" disabled={busy || !canUp} onClick={() => onMove(-1)} aria-label="Move up">
                  <ArrowUp />
                </button>
                <button className="btn-sm btn-ghost btn-icon" disabled={busy || !canDown} onClick={() => onMove(1)} aria-label="Move down">
                  <ArrowDown />
                </button>
              </>
            )}
            <button className={`btn-sm ${editing ? "is-active" : ""}`} onClick={() => setEditing((e) => !e)}>
              {editing ? <X /> : offline ? <StickyNote /> : <Pencil />}
              {editing ? "Close" : offline ? "Remarks" : "Edit"}
            </button>
          </div>
        )}
      </div>
      {editing && offline && (
        <div className="editor">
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
    <div className="timing mono">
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
    if (!(await confirmDialog({ title: `Delete “${item.title}”?`, message: "It is removed from the program. Its files stay in the Files tab.", confirmLabel: "Delete item", danger: true }))) return;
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
    <form className="editor" onSubmit={save}>
      <fieldset disabled={busy} className="stack">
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
          <span className="small strong text-2">Files for this item, in presentation order</span>
          {assigned.length === 0 && <span className="muted small">No files yet: use Add file on the item.</span>}
          {assigned.map((id, i) => {
            const f = files.find((x) => x.id === id);
            if (!f) return null;
            return (
              <div key={id} className="row" style={{ gap: 4 }}>
                <span className="chip">
                  <span className="muted mono">{i + 1}</span>
                  <FileIcon category={f.category} />
                  {f.displayName}
                </span>
                <button type="button" className="btn-sm btn-ghost btn-icon" disabled={i === 0} onClick={() => moveFile(id, -1)} aria-label="Move file up">
                  <ArrowUp />
                </button>
                <button type="button" className="btn-sm btn-ghost btn-icon" disabled={i === assigned.length - 1} onClick={() => moveFile(id, 1)} aria-label="Move file down">
                  <ArrowDown />
                </button>
                <button type="button" className="btn-sm btn-ghost btn-icon" onClick={() => toggleFile(id)} aria-label={`Remove ${f.displayName}`}>
                  <X />
                </button>
              </div>
            );
          })}

        </div>
        <div className="spread">
          <button className="btn-primary">{busy ? "Saving…" : "Save item"}</button>
          <button type="button" className="btn-danger" onClick={remove}>
            <Trash2 />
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
      {error && (
        <div className="error">
          <AlertCircle />
          <span>{error}</span>
        </div>
      )}
      <fieldset disabled={busy} className="add-row">
        <label className="grow" style={{ minWidth: 200 }}>
          Title
          <input id="add-item-title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Opening remarks" />
        </label>
        <label style={{ width: 230 }}>
          Planned start
          <input type="datetime-local" required value={start || defaultStart} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label style={{ width: 110 }}>
          Minutes
          <input type="number" min={0} max={1440} required value={duration} onChange={(e) => setDuration(e.target.value)} />
        </label>
        <button className="btn-primary">
          <Plus />
          Add
        </button>
      </fieldset>
    </form>
  );
}
