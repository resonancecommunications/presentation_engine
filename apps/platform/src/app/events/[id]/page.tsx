"use client";

import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  computeTimeline,
  EVENT_STATUS_LABELS,
  EVENT_STATUS_TRANSITIONS,
  type EventStatus,
} from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtDateTime, fmtDelta, fmtTime, toLocalInput } from "@/lib/format";
import type { ActivityRow, DeviceRow, EventRow, Workspace } from "@/lib/types";
import { ProgramList } from "@/components/workspace/ProgramList";
import { FilesPanel } from "@/components/workspace/FilesPanel";
import { PresentationPanel } from "@/components/workspace/PresentationPanel";
import { LivePanel } from "@/components/workspace/LivePanel";
import { ChecklistPanel } from "@/components/workspace/ChecklistPanel";
import { ReadinessPanel } from "@/components/workspace/ReadinessPanel";
import { EventForm, toPayload, valuesFromEvent } from "@/components/EventForm";

/** Server refresh interval (keeps multiple devices consistent until live push exists). */
const POLL_MS = 10_000;
/** Local clock tick for delay calculations. */
const TICK_MS = 15_000;

type Tab = "live" | "program" | "files" | "presentation" | "checklist" | "details" | "activity";

const TRANSITION_LABELS: Partial<Record<`${EventStatus}>${EventStatus}`, string>> = {
  "draft>in_preparation": "Start preparation",
  "in_preparation>draft": "Back to draft",
  "in_preparation>ready": "Mark ready",
  "ready>in_preparation": "Back to preparation",
  "ready>live": "Go live",
  "live>completed": "Complete event",
  "completed>live": "Resume live",
  "completed>archived": "Archive",
  "archived>completed": "Restore",
};

export default function WorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const clockOffset = useRef(0);

  useEffect(() => {
    api<{ devices: DeviceRow[] }>("/api/devices").then((r) => setDevices(r.devices)).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    try {
      const data = await api<Workspace>(`/api/events/${id}`);
      clockOffset.current = Date.parse(data.serverTime) - Date.now();
      setWs(data);
      setNow(Date.now());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);

  useEffect(() => {
    load();
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  // Recompute timing locally so delays keep moving between server refreshes.
  const timeline = useMemo(
    () => (ws ? computeTimeline(ws.items, now + clockOffset.current) : null),
    [ws, now],
  );

  if (!ws || !timeline) {
    return error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>;
  }

  const { event, items } = ws;
  const readOnly = event.status === "archived";
  // Default: the live dashboard when the event is about to run or running.
  const activeTab: Tab = tab ?? (event.status === "ready" || event.status === "live" ? "live" : "program");

  return (
    <div className="stack">
      <EventHeader event={event} onChanged={load} onError={setError} />
      {error && (
        <div className="error spread">
          <span>{error}</span>
          <button className="btn-sm btn-ghost" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      {readOnly && <div className="notice">This event is archived and read-only. Restore it to make changes.</div>}

      <LiveSummary ws={ws} timeline={timeline} />

      <div className="tabs" role="tablist">
        {(["live", "program", "files", "presentation", "checklist", "details", "activity"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={activeTab === t} className={activeTab === t ? "active" : ""} onClick={() => setTab(t)}>
            {t === "live"
              ? "Live"
              : t === "program"
                ? `Program (${items.length})`
                : t === "files"
                  ? `Files (${ws.files.length})`
                  : t === "presentation"
                    ? `Presentation${ws.devices.some((d) => d.online) ? " ●" : ""}`
                    : t === "checklist"
                      ? `Checklist${ws.checklist.length ? ` (${ws.checklist.filter((c) => c.done).length}/${ws.checklist.length})` : ""}`
                      : t === "details"
                        ? "Details"
                        : "Activity"}
          </button>
        ))}
      </div>

      {activeTab === "live" && (
        <LivePanel
          event={event}
          items={items}
          files={ws.files}
          devices={ws.devices}
          checklist={ws.checklist}
          timeline={timeline}
          now={now + clockOffset.current}
          readOnly={readOnly}
          onChanged={load}
          onError={setError}
          onNavigate={(t) => setTab(t)}
        />
      )}
      {activeTab === "program" && (
        <ProgramList
          eventId={event.id}
          items={items}
          files={ws.files}
          timeline={timeline}
          readOnly={readOnly}
          defaultStart={toLocalInput(event.startsAt)}
          onChanged={load}
          onError={setError}
        />
      )}
      {activeTab === "files" && (
        <FilesPanel
          eventId={event.id}
          files={ws.files}
          items={items}
          devices={ws.devices}
          readOnly={readOnly}
          onChanged={load}
          onError={setError}
        />
      )}
      {activeTab === "presentation" && <ReadinessPanel eventId={event.id} onError={setError} />}
      {activeTab === "presentation" && (
        <PresentationPanel
          eventId={event.id}
          assigned={ws.devices}
          allDevices={devices}
          files={ws.files}
          readOnly={readOnly}
          onChanged={load}
          onError={setError}
        />
      )}
      {activeTab === "checklist" && (
        <ChecklistPanel eventId={event.id} items={ws.checklist} readOnly={readOnly} onChanged={load} onError={setError} />
      )}
      {activeTab === "details" && <DetailsTab event={event} readOnly={readOnly} onSaved={load} />}
      {activeTab === "activity" && <ActivityTab eventId={event.id} />}
    </div>
  );
}

function EventHeader({ event, onChanged, onError }: { event: EventRow; onChanged: () => Promise<void>; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);

  async function transition(to: EventStatus) {
    if (to === "archived" && !confirm("Archive this event? It becomes read-only.")) return;
    setBusy(true);
    try {
      await api(`/api/events/${event.id}/status`, { body: { status: to } });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="spread">
      <div>
        <div className="row" style={{ gap: 10 }}>
          <h1 style={{ margin: 0 }}>{event.title}</h1>
          <span className={`badge s-${event.status}`}>{EVENT_STATUS_LABELS[event.status]}</span>
        </div>
        <div className="muted">
          {fmtDate(event.startsAt)} · {fmtTime(event.startsAt)}–{fmtTime(event.endsAt)}
          {event.venue ? ` · ${event.venue}` : ""}
          {event.coordinatorName ? ` · ${event.coordinatorName}` : ""}
        </div>
      </div>
      <div className="row">
        {EVENT_STATUS_TRANSITIONS[event.status].map((to) => (
          <button
            key={to}
            disabled={busy}
            className={to === "live" ? "btn-primary" : to === "archived" || to === "draft" ? "btn-ghost" : ""}
            onClick={() => transition(to)}
          >
            {TRANSITION_LABELS[`${event.status}>${to}`] ?? EVENT_STATUS_LABELS[to]}
          </button>
        ))}
      </div>
    </div>
  );
}

function LiveSummary({ ws, timeline }: { ws: Workspace; timeline: ReturnType<typeof computeTimeline> }) {
  const current = ws.items.find((i) => i.id === timeline.currentItemId);
  const next = ws.items.find((i) => i.id === timeline.nextItemId);
  const delay = timeline.currentDelayMinutes;
  const hasStarted = ws.items.some((i) => i.status !== "pending");
  const overall = timeline.plannedEnd && timeline.projectedEnd ? Math.round((timeline.projectedEnd - timeline.plannedEnd) / 60_000) : 0;

  return (
    <div className="card live-bar">
      <div className="stat">
        <div className="k">Now</div>
        <div className="v">{current ? current.title : "—"}</div>
      </div>
      <div className="stat">
        <div className="k">Next</div>
        <div className="v">{next ? `${fmtTime(timeline.items.find((t) => t.id === next.id)?.projectedStart)} ${next.title}` : "—"}</div>
      </div>
      <div className="stat">
        <div className="k">Schedule</div>
        <div className={`v ${delay > 0 ? "late" : delay < 0 ? "early" : ""}`}>
          {hasStarted || delay > 0 ? (delay === 0 ? "On time" : delay > 0 ? `${delay} min behind` : `${-delay} min ahead`) : "Not started"}
        </div>
      </div>
      <div className="stat">
        <div className="k">
          Progress · ends {fmtTime(timeline.projectedEnd)}
          {overall ? ` (${fmtDelta(overall)})` : ""}
        </div>
        <div className="v">
          {timeline.completedCount}/{timeline.totalCount - timeline.skippedCount} done
          {timeline.skippedCount ? <span className="muted small"> · {timeline.skippedCount} skipped</span> : null}
        </div>
      </div>
    </div>
  );
}

function DetailsTab({ event, readOnly, onSaved }: { event: EventRow; readOnly: boolean; onSaved: () => Promise<void> }) {
  const router = useRouter();
  // Keyed on version: polling replaces the object every few seconds, and the
  // form must only reset when the event actually changed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const initial = useMemo(() => valuesFromEvent(event), [event.id, event.version]);
  const [saved, setSaved] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function remove() {
    if (!confirm("Permanently delete this draft event and its program?")) return;
    try {
      await api(`/api/events/${event.id}`, { method: "DELETE" });
      router.push("/events");
    } catch (err) {
      setDeleteError(errorMessage(err));
    }
  }

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <div className="card">
        {saved && <div className="notice" style={{ marginBottom: 12 }}>Saved.</div>}
        <EventForm
          initial={initial}
          submitLabel="Save changes"
          disabled={readOnly}
          onSubmit={async (v) => {
            await api(`/api/events/${event.id}`, { method: "PATCH", body: { ...toPayload(v), version: event.version } });
            setSaved(true);
            setTimeout(() => setSaved(false), 2500);
            await onSaved();
          }}
        />
      </div>
      <div className="card stack muted small">
        <div>Created {fmtDateTime(event.createdAt)} · Last updated {fmtDateTime(event.updatedAt)} · Version {event.version}</div>
        {event.wentLiveAt && <div>Went live {fmtDateTime(event.wentLiveAt)}</div>}
        {event.completedAt && <div>Completed {fmtDateTime(event.completedAt)}</div>}
      </div>
      {event.status === "draft" && (
        <div className="card stack">
          <h3>Delete event</h3>
          <p className="muted small">Only draft events can be deleted. Other events should be archived.</p>
          {deleteError && <div className="error">{deleteError}</div>}
          <div>
            <button className="btn-danger" onClick={remove}>
              Delete event
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const ACTION_LABELS: Record<string, string> = {
  "event.created": "Event created",
  "event.updated": "Event details updated",
  "event.status_changed": "Event status",
  "item.created": "Item added",
  "item.updated": "Item edited",
  "item.deleted": "Item deleted",
  "item.reordered": "Program reordered",
  "item.status_changed": "Item status",
  "item.files_changed": "Item files changed",
  "file.uploaded": "File uploaded",
  "file.version_uploaded": "New file version",
  "file.renamed": "File renamed",
  "file.deleted": "File deleted",
  "event.devices_changed": "Presentation computers changed",
  "checklist.added": "Checklist item added",
  "checklist.template_added": "Starter checklist added",
  "checklist.checked": "Checked",
  "checklist.unchecked": "Unchecked",
  "checklist.removed": "Checklist item removed",
  "readiness.verify_requested": "File verification requested",
  "presentation.command": "Presentation",
};

function describe(a: ActivityRow): string {
  const d = a.details ?? {};
  const label = ACTION_LABELS[a.action] ?? a.action;
  const title = typeof d.title === "string" ? ` “${d.title}”` : "";
  const change = d.from && d.to ? `: ${String(d.from)} → ${String(d.to)}` : "";
  const auto = d.automatic ? " (automatic)" : "";
  if (a.action === "file.version_uploaded") return `${label}${title}: v${String(d.version)}`;
  if (a.action === "presentation.command") return `${label}: ${String(d.command).replace(/_/g, " ").toLowerCase()} on ${String(d.device)}${d.ok ? "" : " (failed)"}`;
  return `${label}${a.action.startsWith("event.status") ? "" : title}${change}${auto}`;
}

function ActivityTab({ eventId }: { eventId: string }) {
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ activity: ActivityRow[] }>(`/api/events/${eventId}/activity`)
      .then((r) => setRows(r.activity))
      .catch((e) => setError(errorMessage(e)));
  }, [eventId]);

  if (error) return <div className="error">{error}</div>;
  if (!rows) return <p className="muted">Loading…</p>;
  return (
    <div className="card">
      <ul className="activity">
        {rows.map((a) => (
          <li key={a.id} className="spread">
            <span>{describe(a)}</span>
            <span className="muted small mono">
              {a.userName ?? "system"} · {fmtDateTime(a.createdAt)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
