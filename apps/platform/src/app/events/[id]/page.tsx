"use client";

import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  computeTimeline,
  EVENT_STATUS_LABELS,
  EVENT_STATUS_TRANSITIONS,
  projectOps,
  type EventStatus,
} from "@resonance/shared";
import { api, ApiError, errorMessage } from "@/lib/api";
import { kv } from "@/lib/offline/idb";
import { syncEngine } from "@/lib/offline/sync";
import { usePendingOps, useSyncState } from "@/lib/offline/hooks";
import { fmtDate, fmtDateTime, fmtDelta, fmtTime, toLocalInput } from "@/lib/format";
import type { ActivityRow, DeviceRow, EventRow, Workspace } from "@/lib/types";
import { ProgramList } from "@/components/workspace/ProgramList";
import { FilesPanel } from "@/components/workspace/FilesPanel";
import { PresentationPanel } from "@/components/workspace/PresentationPanel";
import { LivePanel } from "@/components/workspace/LivePanel";
import { ChecklistPanel } from "@/components/workspace/ChecklistPanel";
import { ReadinessPanel } from "@/components/workspace/ReadinessPanel";
import { EventForm, toPayload, valuesFromEvent } from "@/components/EventForm";
import { RemarksEditor } from "@/components/RemarksEditor";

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
  const [base, setBase] = useState<Workspace | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sync = useSyncState();
  const pendingOps = usePendingOps(id);
  const [tab, setTab] = useState<Tab | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const clockOffset = useRef(0);

  useEffect(() => {
    api<{ devices: DeviceRow[] }>("/api/devices").then((r) => setDevices(r.devices)).catch(() => {});
  }, []);

  /**
   * Online: fetch and keep a snapshot on this device. Offline (network error or
   * platform unreachable): show the last snapshot; changes made meanwhile are
   * applied on top from the outbox (projection below).
   */
  const load = useCallback(async () => {
    try {
      const data = await api<Workspace>(`/api/events/${id}`);
      clockOffset.current = Date.parse(data.serverTime) - Date.now();
      setBase(data);
      setSnapshotAt(null);
      setNow(Date.now());
      void kv.set(`ws:${id}`, { data, savedAt: Date.now() });
    } catch (err) {
      const unreachable = err instanceof TypeError || (err instanceof ApiError && err.status >= 502);
      if (!unreachable) return setError(errorMessage(err));
      syncEngine.reportOffline();
      const snap = await kv.get<{ data: Workspace; savedAt: number }>(`ws:${id}`);
      if (snap) {
        setBase((cur) => cur ?? snap.data);
        setSnapshotAt((cur) => cur ?? snap.savedAt);
      } else if (!base) {
        setError("You are offline and this event has not been opened on this device before.");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Reload after each successful sync (fresh server state replaces the projection).
  useEffect(() => {
    if (sync.revision > 0) void load();
  }, [sync.revision, load]);

  const ws = useMemo(() => (base ? projectOps(base, pendingOps).workspace : null), [base, pendingOps]);
  const offline = snapshotAt !== null || !sync.online;
  const notices = sync.notices.filter((n) => n.eventId === id);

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
  /** Structure edits (schedule, files, assignments) need the platform. */
  const structureLocked = readOnly || offline;
  // Default: the live dashboard when the event is about to run or running.
  const activeTab: Tab = tab ?? (event.status === "ready" || event.status === "live" ? "live" : "program");

  return (
    <div className="stack">
      <EventHeader event={event} onError={setError} />
      {offline && (
        <div className="notice" role="status" data-testid="offline-banner">
          <strong>Offline.</strong>{" "}
          {snapshotAt ? `Showing what this device saved at ${fmtTime(snapshotAt)}. ` : ""}
          Program status, remarks and checklist changes are kept on this device and sync automatically when the connection
          returns. Schedule editing and uploads need a connection. For the screen, use live control on the venue network.
        </div>
      )}
      {notices.map((n) => (
        <div key={n.opId} className={`${n.status === "merged" ? "notice" : "error"} spread`}>
          <span>
            <strong>{n.status === "merged" ? "Merged" : n.status === "superseded" ? "Not applied (newer change exists)" : "Not applied"}:</strong> {n.message}
          </span>
          <button className="btn-sm btn-ghost" onClick={() => syncEngine.dismissNotice(n.opId)}>
            Dismiss
          </button>
        </div>
      ))}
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
          offline={offline}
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
          offline={offline}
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
          readOnly={structureLocked}
          onChanged={load}
          onError={setError}
        />
      )}
      {activeTab === "presentation" && !offline && <ReadinessPanel eventId={event.id} onError={setError} />}
      {activeTab === "presentation" && (
        <PresentationPanel
          eventId={event.id}
          assigned={ws.devices}
          allDevices={devices}
          files={ws.files}
          readOnly={structureLocked}
          onChanged={load}
          onError={setError}
        />
      )}
      {activeTab === "checklist" && (
        <ChecklistPanel eventId={event.id} items={ws.checklist} readOnly={readOnly} offline={offline} onError={setError} />
      )}
      {activeTab === "details" && <DetailsTab event={event} readOnly={readOnly} offline={offline} onSaved={load} onError={setError} />}
      {activeTab === "activity" && (offline ? <div className="card muted">The activity history needs a connection.</div> : <ActivityTab eventId={event.id} />)}
    </div>
  );
}

function EventHeader({ event, onError }: { event: EventRow; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);

  // Recorded as an offline-capable operation (applied locally at once, synced when possible).
  async function transition(to: EventStatus) {
    if (to === "archived" && !confirm("Archive this event? It becomes read-only.")) return;
    setBusy(true);
    try {
      await syncEngine.submit({ kind: "event.status", eventId: event.id, status: to });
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

function DetailsTab({
  event,
  readOnly,
  offline,
  onSaved,
  onError,
}: {
  event: EventRow;
  readOnly: boolean;
  offline: boolean;
  onSaved: () => Promise<void>;
  onError: (m: string) => void;
}) {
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
      {offline ? (
        <div className="card stack">
          <p className="muted small">Offline: event details can be edited when the connection returns. Remarks can be recorded now.</p>
          <RemarksEditor eventId={event.id} value={event.remarks} label="Event remarks" disabled={readOnly} onError={onError} />
        </div>
      ) : (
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
      )}
      <div className="card stack muted small">
        <div>Created {fmtDateTime(event.createdAt)} · Last updated {fmtDateTime(event.updatedAt)} · Version {event.version}</div>
        {event.wentLiveAt && <div>Went live {fmtDateTime(event.wentLiveAt)}</div>}
        {event.completedAt && <div>Completed {fmtDateTime(event.completedAt)}</div>}
      </div>
      {event.status === "draft" && !offline && (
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
