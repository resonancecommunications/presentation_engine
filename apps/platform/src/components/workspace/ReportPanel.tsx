"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FileDown, ImagePlus, NotebookPen, Trash2, WifiOff } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { uploadFile } from "@/lib/upload";
import { buildReport, photoUrl, type ReportData, type ReportPhoto } from "@/lib/report";
import type { ChecklistRow, EventRow, ItemRow } from "@/lib/types";
import { fmtDateTime } from "@/lib/format";
import { confirmDialog } from "@/components/ui";
import { dayLabel, DayFacts, DayTable, SummaryTiles } from "@/components/report/ReportParts";

/**
 * Event report: planned vs actual per day and for the whole event, with the
 * coordinator's notes and photos. Printable as a PDF for the client.
 */
export function ReportPanel({
  event,
  items,
  checklist,
  readOnly,
  offline,
  onError,
}: {
  event: EventRow;
  items: ItemRow[];
  checklist: ChecklistRow[];
  readOnly: boolean;
  offline: boolean;
  onError: (m: string) => void;
}) {
  const [data, setData] = useState<ReportData | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<ReportData>(`/api/events/${event.id}/report`));
    } catch (err) {
      onError(errorMessage(err));
    }
  }, [event.id, onError]);
  useEffect(() => {
    if (!offline) void load();
  }, [load, offline]);

  const { days, summary } = useMemo(() => buildReport(items, checklist), [items, checklist]);

  if (offline) {
    return (
      <div className="card empty">
        <WifiOff />
        <strong>The report needs a connection</strong>
        <span>Notes and photos are saved on the platform. Timings recorded offline appear here once they sync.</span>
      </div>
    );
  }
  if (!data) return <div className="skeleton" style={{ height: 320 }} />;

  const final = event.status === "completed" || event.status === "archived";
  return (
    <div className="stack-lg">
      <div className="spread">
        <div className="stack-sm">
          <h2>Event report</h2>
          <p className="muted small">Timings come from the program. Add notes and photos for each day and for the whole event.</p>
        </div>
        <a className="btn btn-primary" href={`/events/${event.id}/report/print?print=1`} target="_blank" rel="noreferrer">
          <FileDown />
          Download PDF
        </a>
      </div>

      {final && (
        <div className="alert alert-ok">
          <CheckCircle2 />
          <span>
            <strong>The event is complete.</strong> This is the final report: check the notes and photos, then download the PDF for the client.
          </span>
        </div>
      )}

      <SummaryTiles s={summary} />

      {days.length === 0 && (
        <div className="card empty">
          <NotebookPen />
          <span>Add program items to build the report.</span>
        </div>
      )}

      {days.map((d) => (
        <section key={d.key} className="card stack" data-testid="report-day">
          <div className="card-head">
            <h3>{dayLabel(d, days.length)}</h3>
            <span className={`badge ${d.complete ? "badge-ok" : d.actualStart ? "badge-live" : "no-dot"}`}>{d.complete ? "Day complete" : d.actualStart ? "In progress" : "Not started"}</span>
          </div>
          <DayFacts day={d} />
          <DayTable day={d} />
          <NoteEditor eventId={event.id} day={d.key} data={data} readOnly={readOnly} label={days.length > 1 ? `Notes for day ${d.number}` : "Notes for the day"} onSaved={setData} onError={onError} />
          <PhotoGrid eventId={event.id} day={d.key} photos={data.photos.filter((p) => p.day === d.key)} readOnly={readOnly} onChanged={load} onError={onError} />
        </section>
      ))}

      <section className="card stack">
        <div className="card-head">
          <h3>Whole event</h3>
        </div>
        <NoteEditor
          eventId={event.id}
          day=""
          data={data}
          readOnly={readOnly}
          label="Summary for the client"
          placeholder="What went well, issues and how they were handled, follow-ups…"
          onSaved={setData}
          onError={onError}
        />
        <PhotoGrid eventId={event.id} day="" photos={data.photos.filter((p) => p.day === "" || !days.some((d) => d.key === p.day))} readOnly={readOnly} onChanged={load} onError={onError} />
      </section>
    </div>
  );
}

function NoteEditor({
  eventId,
  day,
  data,
  readOnly,
  label,
  placeholder = "How the day went: changes to the program, incidents, feedback…",
  onSaved,
  onError,
}: {
  eventId: string;
  day: string;
  data: ReportData;
  readOnly: boolean;
  label: string;
  placeholder?: string;
  onSaved: (d: ReportData) => void;
  onError: (m: string) => void;
}) {
  const note = data.notes.find((n) => n.day === day);
  const [text, setText] = useState(note?.body ?? "");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const base = useRef(note?.body ?? "");
  // Follow saved changes (e.g. another coordinator) while not being edited.
  useEffect(() => {
    if (text === base.current) setText(note?.body ?? "");
    base.current = note?.body ?? "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.body]);
  const dirty = text.trim() !== (note?.body ?? "");

  async function save() {
    setBusy(true);
    try {
      onSaved(await api<ReportData>(`/api/events/${eventId}/report/notes`, { method: "PUT", body: { day, body: text } }));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack-sm">
      <label>
        {label}
        <textarea value={text} maxLength={20000} disabled={readOnly} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="row">
        <button className={`btn-sm ${dirty ? "btn-primary" : ""}`} disabled={readOnly || busy || !dirty} onClick={() => void save()}>
          Save notes
        </button>
        {saved && <span className="small muted">Saved</span>}
        {!saved && note && (
          <span className="xsmall muted">
            Last saved {fmtDateTime(note.updatedAt)}
            {note.updatedByName ? ` by ${note.updatedByName}` : ""}
          </span>
        )}
      </div>
    </div>
  );
}

function PhotoGrid({
  eventId,
  day,
  photos,
  readOnly,
  onChanged,
  onError,
}: {
  eventId: string;
  day: string;
  photos: ReportPhoto[];
  readOnly: boolean;
  onChanged: () => Promise<void>;
  onError: (m: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<{ name: string; progress: number }[]>([]);

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    const files = Array.from(list);
    setUploading(files.map((f) => ({ name: f.name, progress: 0 })));
    for (const [i, f] of files.entries()) {
      try {
        await uploadFile(`/api/events/${eventId}/report/photos?day=${day}`, f, (p) => setUploading((u) => u.map((x, j) => (j === i ? { ...x, progress: p } : x)))).promise;
      } catch (err) {
        onError(`${f.name}: ${errorMessage(err)}`);
      }
    }
    setUploading([]);
    await onChanged();
  }

  async function caption(p: ReportPhoto, value: string) {
    if ((p.caption ?? "") === value.trim()) return;
    try {
      await api(`/api/events/${eventId}/report/photos/${p.id}`, { method: "PATCH", body: { caption: value.trim() || null } });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function remove(p: ReportPhoto) {
    if (!(await confirmDialog({ title: "Remove this photo?", message: "It is removed from the report.", confirmLabel: "Remove", danger: true }))) return;
    try {
      await api(`/api/events/${eventId}/report/photos/${p.id}`, { method: "DELETE" });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <div className="stack-sm">
      <div className="spread">
        <span className="small strong text-2">Photos{photos.length ? ` (${photos.length})` : ""}</span>
        {!readOnly && (
          <>
            <button className="btn-sm" onClick={() => input.current?.click()} disabled={uploading.length > 0}>
              <ImagePlus />
              Add photos
            </button>
            <input
              ref={input}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              hidden
              aria-label="Add photos"
              onChange={(e) => {
                void upload(e.target.files);
                e.target.value = "";
              }}
            />
          </>
        )}
      </div>
      {uploading.map((u) => (
        <div key={u.name} className="row-nowrap small">
          <span className="truncate" style={{ maxWidth: 220 }}>
            {u.name}
          </span>
          <div className="progress grow">
            <div style={{ width: `${Math.round(u.progress * 100)}%` }} />
          </div>
        </div>
      ))}
      {photos.length > 0 ? (
        <div className="photo-grid">
          {photos.map((p) => (
            <figure key={p.id} className="photo" data-testid="report-photo">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photoUrl(eventId, p.id)} alt={p.caption ?? "Event photo"} loading="lazy" />
              <figcaption>
                {readOnly ? (
                  <span className="small">{p.caption}</span>
                ) : (
                  <input
                    defaultValue={p.caption ?? ""}
                    placeholder="Caption"
                    aria-label="Caption"
                    maxLength={500}
                    onBlur={(e) => void caption(p, e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                  />
                )}
                {!readOnly && (
                  <button className="btn-sm btn-ghost btn-icon" aria-label="Remove photo" onClick={() => void remove(p)}>
                    <Trash2 />
                  </button>
                )}
              </figcaption>
            </figure>
          ))}
        </div>
      ) : (
        uploading.length === 0 && <p className="xsmall muted">No photos yet. JPEG, PNG or WebP, up to 20 MB each.</p>
      )}
    </div>
  );
}
