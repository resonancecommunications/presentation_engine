"use client";

import { Suspense, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  AlertCircle,
  CalendarClock,
  CheckSquare,
  ChevronLeft,
  Flag,
  ChevronRight,
  Clock,
  FileText,
  Files,
  GitMerge,
  Info,
  ListOrdered,
  MapPin,
  MonitorPlay,
  Radio,
  NotebookPen,
  Settings2,
  Trash2,
  WifiOff,
  Archive,
  ClipboardList,
  MonitorSmartphone,
  X,
  Megaphone,
  UsersRound,
} from "lucide-react";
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
import { LivePanel } from "@/components/workspace/LivePanel";
import { ChecklistPanel } from "@/components/workspace/ChecklistPanel";
import { ProgressRing } from "@/components/checklist";
import { ReportPanel } from "@/components/workspace/ReportPanel";
import { buildReport } from "@/lib/report";
import { EventForm, toPayload, valuesFromEvent } from "@/components/EventForm";
import { RemarksEditor } from "@/components/RemarksEditor";
import { confirmDialog } from "@/components/ui";
import { useMe, useSetSubnav, useSetTopbar } from "@/components/AppShell";
import { PeoplePanel } from "@/components/workspace/PeoplePanel";
import { DevicesPanel } from "@/components/workspace/DevicesPanel";
import { ReadinessPanel } from "@/components/workspace/ReadinessPanel";
import { ImportantBanner, UpdatesPanel, useEventUpdates } from "@/components/workspace/Updates";
import type { ViewerWorkspace } from "@/lib/types";

/** Server refresh interval (keeps multiple devices consistent until live push exists). */
const POLL_MS = 10_000;
/** Local clock tick for delay calculations. */
const TICK_MS = 15_000;

/**
 * The workspace is organised by phase: Pre-event (checklist, files, details),
 * Live (the run of show beside the screen controls) and Post-event (report,
 * activity). Presentation, Devices, People and Updates are opened from the
 * sidebar (EventNav in AppShell). The view lives in the URL (?tab=…).
 */
type Tab = "live" | "program" | "files" | "devices" | "people" | "updates" | "status" | "checklist" | "report" | "details" | "activity";
const TABS: Tab[] = ["live", "program", "files", "devices", "people", "updates", "status", "checklist", "report", "details", "activity"];
const PRE_TABS: Tab[] = ["details", "checklist", "files", "program"];
const POST_TABS: Tab[] = ["report", "activity"];
type Phase = "pre" | "live" | "post" | "side";
const LIVE_TABS: Tab[] = ["live"];
const phaseOf = (t: Tab): Phase => (LIVE_TABS.includes(t) ? "live" : PRE_TABS.includes(t) ? "pre" : POST_TABS.includes(t) ? "post" : "side");
/** Default view: Live when the event is about to run or running, Post-event once it is over, Pre-event before. */
const defaultTabFor = (status: EventStatus): Tab =>
  status === "ready" || status === "live" ? "live" : status === "completed" || status === "archived" ? "report" : "details";
const PHASE_LABELS: Record<Phase, string> = { pre: "Pre-event", live: "Live", post: "Post-event", side: "Event" };
const TAB_LABELS: Record<Tab, string> = {
  live: "Event",
  program: "Program Schedule",
  checklist: "Checklist",
  files: "Files",
  details: "Event Details",
  report: "Report",
  activity: "Activity",
  devices: "Devices",
  people: "People",
  updates: "Updates",
  status: "Status",
};
/** Older links (?tab=presentation) open the Live page (Event), which now holds the readiness check. */
const normalizeTab = (t: string | null): Tab | null => (t === "presentation" ? "live" : t && (TABS as string[]).includes(t) ? (t as Tab) : null);

/** ?tab=updates (links from notifications). */
function tabFromUrl<T extends string>(allowed: readonly T[]): T | null {
  if (typeof window === "undefined") return null;
  const t = new URLSearchParams(window.location.search).get("tab");
  return t && (allowed as readonly string[]).includes(t) ? (t as T) : null;
}

/** The transition that moves the event forward gets the primary button. */
const FORWARD = ["draft>in_preparation", "in_preparation>ready", "ready>live", "live>completed", "completed>archived"];

const TRANSITION_LABELS: Partial<Record<`${EventStatus}>${EventStatus}`, string>> = {
  "draft>in_preparation": "Start Preparation",
  "in_preparation>draft": "Back to Draft",
  "in_preparation>ready": "Mark Ready",
  "ready>in_preparation": "Back to Preparation",
  "ready>live": "Go Live",
  "live>completed": "Complete Event",
  "completed>live": "Resume Live",
  "completed>archived": "Archive",
  "archived>completed": "Restore",
};

export default function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const me = useMe();
  return me?.role === "viewer" ? (
    <ViewerEvent id={id} />
  ) : (
    <Suspense>
      <StaffWorkspace id={id} />
    </Suspense>
  );
}

function StaffWorkspace({ id }: { id: string }) {
  const admin = useMe()?.role === "admin";
  const [base, setBase] = useState<Workspace | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sync = useSyncState();
  const pendingOps = usePendingOps(id);
  const router = useRouter();
  const search = useSearchParams();
  const tab = normalizeTab(search.get("tab"));
  const setTab = useCallback((t: Tab) => router.replace(`/events/${id}?tab=${t}`, { scroll: false }), [id, router]);
  const [now, setNow] = useState(() => Date.now());
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const clockOffset = useRef(0);
  const promptKey = `resonance.reportPrompt.${id}`;
  const [dismissedPrompt, setDismissed] = useState<string | null>(() => {
    try {
      return localStorage.getItem(promptKey);
    } catch {
      return null;
    }
  });
  const setDismissedPrompt = (k: string) => {
    setDismissed(k);
    try {
      localStorage.setItem(promptKey, k);
    } catch {
      /* private mode */
    }
  };

  useEffect(() => {
    if (admin) api<{ devices: DeviceRow[] }>("/api/devices").then((r) => setDevices(r.devices)).catch(() => {});
  }, [admin]);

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
  const feed = useEventUpdates(id, normalizeTab(search.get("tab")) === "updates");

  // The event's side nav (every view of the event, grouped by phase), next to the collapsed main nav.
  const setSubnav = useSetSubnav();
  const navEvent = ws?.event ?? null;
  const navCounts = {
    checklist: ws?.checklist.length ? `${ws.checklist.filter((c) => c.done).length}/${ws.checklist.length}` : undefined,
    files: ws ? String(ws.files.length) : undefined,
    devices: ws ? String(ws.devices.length) : undefined,
    people: ws?.contacts?.length ? String(ws.contacts.length) : undefined,
    updates: feed.unread ? String(feed.unread) : undefined,
  };
  const navOnline = ws?.devices.some((d) => d.online) ?? false;
  const navKey = JSON.stringify([navCounts, navOnline, navEvent && [navEvent.title, navEvent.status, navEvent.startsAt, navEvent.endsAt, navEvent.venue]]);
  useEffect(() => {
    if (!navEvent) return;
    setSubnav(
      <EventSideNav
        event={navEvent}
        active={tab ?? defaultTabFor(navEvent.status)}
        admin={admin}
        counts={navCounts}
        unread={feed.unread > 0}
        online={navOnline}
        onError={setError}
      />,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setSubnav, navKey, tab, admin]);
  useEffect(() => () => setSubnav(null), [setSubnav]);

  // The current view's title, as the bar across the top of the content.
  const setTopbar = useSetTopbar();
  const topTab: Tab | null = navEvent ? (tab ?? defaultTabFor(navEvent.status)) : null;
  // The Checklist page shows its progress as a ring before the title.
  const checklistDone = ws?.checklist.filter((c) => c.done).length ?? 0;
  const checklistTotal = ws?.checklist.length ?? 0;
  useEffect(() => {
    if (!navEvent || !topTab) return;
    const p = phaseOf(topTab);
    const head = (
      <div className="view-head" data-testid="view-title">
        <h1>{TAB_LABELS[topTab]}</h1>
        <span className="view-sub">{p === "side" ? navEvent.title : `${PHASE_LABELS[p]} · ${navEvent.title}`}</span>
      </div>
    );
    setTopbar(
      topTab === "checklist" && checklistTotal > 0 ? (
        <div className="view-head-lead">
          <ProgressRing done={checklistDone} total={checklistTotal} />
          {head}
        </div>
      ) : (
        head
      ),
    );
  }, [setTopbar, navEvent?.title, topTab, checklistDone, checklistTotal]);
  useEffect(() => () => setTopbar(null), [setTopbar]);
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
    return error ? (
      <div className="error">
        <AlertCircle />
        <span>{error}</span>
      </div>
    ) : (
      <div className="stack-lg">
        <div className="skeleton" style={{ height: 40, width: "45%" }} />
        <div className="skeleton" style={{ height: 84 }} />
        <div className="skeleton" style={{ height: 320 }} />
      </div>
    );
  }

  const { event, items } = ws;
  const readOnly = event.status === "archived";
  /** Structure edits (schedule, files, assignments) need the platform. */
  const structureLocked = readOnly || offline;
  const activeTab: Tab = tab ?? defaultTabFor(event.status);
  const phase = phaseOf(activeTab);

  return (
    <div className="stack-lg">
      {offline && (
        <div className="notice" role="status" data-testid="offline-banner">
          <WifiOff />
          <span>
            <strong>Offline.</strong> {snapshotAt ? `Showing what this device saved at ${fmtTime(snapshotAt)}. ` : ""}
            Status, remarks and checklist changes are saved here and sync when the connection returns. Schedule edits and uploads need a
            connection; for the screen, use live control on the venue network.
          </span>
        </div>
      )}
      {notices.map((n) => (
        <div key={n.opId} className={n.status === "merged" ? "alert alert-info" : "error"}>
          {n.status === "merged" ? <GitMerge /> : <AlertCircle />}
          <span className="alert-body">
            <strong>{n.status === "merged" ? "Merged" : n.status === "superseded" ? "Not applied (newer change exists)" : "Not applied"}:</strong> {n.message}
          </span>
          <button className="btn-sm btn-ghost btn-icon" aria-label="Dismiss" onClick={() => syncEngine.dismissNotice(n.opId)}>
            <X />
          </button>
        </div>
      ))}
      {error && (
        <div className="error" role="alert">
          <AlertCircle />
          <span className="alert-body">{error}</span>
          <button className="btn-sm btn-ghost btn-icon" aria-label="Dismiss" onClick={() => setError(null)}>
            <X />
          </button>
        </div>
      )}
      {readOnly && (
        <div className="alert alert-info">
          <Archive />
          <span>This event is archived and read-only. Restore it to make changes.</span>
        </div>
      )}

      {feed.banner && activeTab !== "updates" && <ImportantBanner update={feed.banner} onOpen={() => setTab("updates")} onDismiss={() => feed.dismiss(feed.banner!.id)} />}
      {activeTab === "live" && <ReportPrompt ws={ws} dismissed={dismissedPrompt} onOpen={() => setTab("report")} onDismiss={setDismissedPrompt} />}

      {activeTab === "live" &&
        (offline ? null : <ReadinessPanel eventId={event.id} onError={setError} />)}
      {activeTab === "live" && <LiveSummary ws={ws} timeline={timeline} />}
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
          program={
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
              canAdd={false}
            />
          }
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
      {activeTab === "devices" && (
        <DevicesPanel eventId={event.id} assigned={ws.devices} allDevices={devices} files={ws.files} admin={admin} readOnly={structureLocked} onChanged={load} onError={setError} />
      )}
      {activeTab === "status" && <StatusPanel event={event} onError={setError} />}
      {activeTab === "people" && <PeoplePanel eventId={event.id} contacts={ws.contacts ?? []} canEdit={!structureLocked} onChanged={load} onError={setError} />}
      {activeTab === "updates" && <UpdatesPanel eventId={event.id} updates={feed.updates} onPosted={feed.reload} onError={setError} />}
      {activeTab === "checklist" && (
        <ChecklistPanel eventId={event.id} items={ws.checklist} readOnly={readOnly} offline={offline} onError={setError} />
      )}
      {activeTab === "report" && (
        <ReportPanel event={event} items={items} checklist={ws.checklist} readOnly={readOnly} offline={offline} onError={setError} />
      )}
      {activeTab === "details" && <DetailsTab event={event} readOnly={readOnly} offline={offline} onSaved={load} onError={setError} />}
      {activeTab === "activity" && (offline ? (
        <div className="card empty">
          <WifiOff />
          <span>The activity history needs a connection.</span>
        </div>
      ) : (
        <ActivityTab eventId={event.id} />
      ))}
    </div>
  );
}

/** Nudges the coordinator to write the report when a day (or the whole event) is complete. */
function ReportPrompt({ ws, dismissed, onOpen, onDismiss }: { ws: Workspace; dismissed: string | null; onOpen: () => void; onDismiss: (key: string) => void }) {
  const { days } = buildReport(ws.items, ws.checklist);
  const final = ws.event.status === "completed" || ws.event.status === "archived";
  const lastDone = [...days].reverse().find((d) => d.complete);
  if (!final && (!lastDone || days.length === 0)) return null;
  const key = final ? "final" : `day-${lastDone!.key}`;
  if (dismissed === key) return null;
  const text = final
    ? "The event is complete: the final report is ready to review and download as a PDF."
    : days.length > 1
      ? `Day ${lastDone!.number} is complete. Add notes and photos for the day while they are fresh.`
      : "The program is complete. Add notes and photos to the report while they are fresh.";
  return (
    <div className="alert alert-info" data-testid="report-prompt">
      <NotebookPen />
      <span className="alert-body">{text}</span>
      <button className="btn-sm" onClick={onOpen}>
        Open Report
      </button>
      <button className="btn-sm btn-ghost btn-icon" aria-label="Dismiss" onClick={() => onDismiss(key)}>
        <X />
      </button>
    </div>
  );
}

const STATUS_FLOW: EventStatus[] = ["draft", "in_preparation", "ready", "live", "completed", "archived"];
const STATUS_HELP: Record<EventStatus, string> = {
  draft: "Being set up. Build the program and upload files.",
  in_preparation: "Files, checklist and presentation computers are being prepared.",
  ready: "Everything is in place. Go live when the event starts.",
  live: "The event is running.",
  completed: "The event is over. Write the report; files can be removed from presentation computers.",
  archived: "Read-only. Restore it to make changes.",
};

/** The event's status: where it is in the flow, and the changes available now. */
function StatusPanel({ event, onError }: { event: EventRow; onError: (m: string) => void }) {
  const at = STATUS_FLOW.indexOf(event.status);
  return (
    <div className="stack-lg" data-testid="status-panel">
      <div className="card stack">
        <div className="row">
          <span className={`badge s-${event.status}`}>{EVENT_STATUS_LABELS[event.status]}</span>
          {event.statusChangedAt && <span className="muted small">since {fmtDateTime(event.statusChangedAt)}</span>}
        </div>
        <p className="text-2" style={{ margin: 0 }}>{STATUS_HELP[event.status]}</p>
        <ol className="status-flow" aria-label="Event status flow">
          {STATUS_FLOW.map((st, i) => (
            <li key={st} className={i < at ? "done" : i === at ? "current" : ""} aria-current={i === at ? "step" : undefined}>
              <span className="dot" />
              {EVENT_STATUS_LABELS[st]}
            </li>
          ))}
        </ol>
      </div>
      <div className="card stack" style={{ maxWidth: 420 }}>
        <h3>Change Status</h3>
        <EventStatusActions event={event} onError={onError} />
      </div>
    </div>
  );
}

/** The event's status changes (Start preparation, Mark ready, Go live…), on the Status page. */
function EventStatusActions({ event, onError }: { event: EventRow; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);

  // Recorded as an offline-capable operation (applied locally at once, synced when possible).
  async function transition(to: EventStatus) {
    if (to === "archived" && !(await confirmDialog({ title: "Archive this event?", message: "It becomes read-only. You can restore it later.", confirmLabel: "Archive" }))) return;
    setBusy(true);
    try {
      await syncEngine.submit({ kind: "event.status", eventId: event.id, status: to });
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const forward = EVENT_STATUS_TRANSITIONS[event.status].find((to) => FORWARD.includes(`${event.status}>${to}`));
  const others = EVENT_STATUS_TRANSITIONS[event.status].filter((to) => to !== forward);
  return (
    <div className="status-actions">
      {forward && (
        <button disabled={busy} className={`btn-block ${forward === "live" ? "btn-dark" : "btn-primary"}`} onClick={() => transition(forward)}>
          {forward === "live" && <Radio />}
          {TRANSITION_LABELS[`${event.status}>${forward}`] ?? EVENT_STATUS_LABELS[forward]}
        </button>
      )}
      {others.map((to) => (
        <button key={to} disabled={busy} className="btn-sm btn-ghost btn-block" onClick={() => transition(to)}>
          {TRANSITION_LABELS[`${event.status}>${to}`] ?? EVENT_STATUS_LABELS[to]}
        </button>
      ))}
    </div>
  );
}

function LiveSummary({ ws, timeline }: { ws: Pick<Workspace, "items">; timeline: ReturnType<typeof computeTimeline> }) {
  const current = ws.items.find((i) => i.id === timeline.currentItemId);
  const next = ws.items.find((i) => i.id === timeline.nextItemId);
  const delay = timeline.currentDelayMinutes;
  const hasStarted = ws.items.some((i) => i.status !== "pending");
  const overall = timeline.plannedEnd && timeline.projectedEnd ? Math.round((timeline.projectedEnd - timeline.plannedEnd) / 60_000) : 0;

  const counted = timeline.totalCount - timeline.skippedCount;
  return (
    <div className="summary">
      <div className={`stat ${current ? "stat-live" : ""}`}>
        <div className="k">
          <Radio /> Now
        </div>
        <div className="v">{current ? current.title : "—"}</div>
        <div className="sub">{current ? `Started ${fmtTime(current.actualStart)}` : "Nothing running"}</div>
      </div>
      <div className="stat">
        <div className="k">
          <ChevronRight /> Next
        </div>
        <div className="v">{next ? next.title : "—"}</div>
        <div className="sub">{next ? `Expected ${fmtTime(timeline.items.find((t) => t.id === next.id)?.projectedStart)}` : "End of program"}</div>
      </div>
      <div className="stat">
        <div className="k">
          <CalendarClock /> Schedule
        </div>
        <div className={`v ${delay > 0 ? "late" : delay < 0 ? "early" : ""}`}>
          {hasStarted || delay > 0 ? (delay === 0 ? "On time" : delay > 0 ? `${delay} min behind` : `${-delay} min ahead`) : "Not started"}
        </div>
        <div className="sub">
          Ends {fmtTime(timeline.projectedEnd)}
          {overall ? ` (${fmtDelta(overall)})` : ""}
        </div>
      </div>
      <div className="stat">
        <div className="k">
          <CheckSquare /> Progress
        </div>
        <div className="v">
          {timeline.completedCount}/{counted} done
        </div>
        <div className="progress ok">
          <div style={{ width: `${counted ? (timeline.completedCount / counted) * 100 : 0}%` }} />
        </div>
        {timeline.skippedCount ? <div className="sub">{timeline.skippedCount} skipped</div> : null}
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
    if (!(await confirmDialog({ title: "Delete this event?", message: "The draft event and its program are deleted permanently.", confirmLabel: "Delete Event", danger: true }))) return;
    try {
      await api(`/api/events/${event.id}`, { method: "DELETE" });
      router.push("/events");
    } catch (err) {
      setDeleteError(errorMessage(err));
    }
  }

  return (
    <div className="stack-lg" style={{ maxWidth: 780 }}>
      {offline ? (
        <div className="card stack">
          <div className="notice">
            <WifiOff />
            <span>Offline: event details can be edited when the connection returns. Remarks can be recorded now.</span>
          </div>
          <RemarksEditor eventId={event.id} value={event.remarks} label="Event remarks" disabled={readOnly} onError={onError} />
        </div>
      ) : (
        <div className="card stack">
          {saved && (
            <div className="alert alert-ok">
              <Info />
              <span>Saved.</span>
            </div>
          )}
          <EventForm
            initial={initial}
            submitLabel="Save Changes"
            submitInTitleBar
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
      <div className="panel stack-sm muted small">
        <div>
          Created {fmtDateTime(event.createdAt)} · Last updated {fmtDateTime(event.updatedAt)} · Version {event.version}
        </div>
        {event.wentLiveAt && <div>Went live {fmtDateTime(event.wentLiveAt)}</div>}
        {event.completedAt && <div>Completed {fmtDateTime(event.completedAt)}</div>}
      </div>
      {event.status === "draft" && !offline && (
        <div className="card stack" style={{ borderColor: "color-mix(in srgb, var(--danger) 30%, var(--border))" }}>
          <h3>Delete Event</h3>
          <p className="muted small">Only draft events can be deleted. Archive other events instead.</p>
          {deleteError && (
            <div className="error">
              <AlertCircle />
              <span>{deleteError}</span>
            </div>
          )}
          <div>
            <button className="btn-danger" onClick={remove}>
              <Trash2 />
              Delete Event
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
  "event.join_opened": "Joining opened for presentation computers",
  "event.join_pin_changed": "New join PIN",
  "event.join_closed": "Joining closed",
  "device.joined": "Presentation computer joined",
  "device.left": "Presentation computer left",
  "device.removed": "Presentation computer removed",
  "device.assigned": "Presentation computer assigned",
  "checklist.added": "Checklist item added",
  "checklist.template_added": "Starter checklist added",
  "checklist.checked": "Checked",
  "checklist.unchecked": "Unchecked",
  "checklist.removed": "Checklist item removed",
  "readiness.verify_requested": "File verification requested",
  "presentation.command": "Presentation",
  "presentation.browser_paired": "Live control opened in a browser",
  "report.note_saved": "Report notes saved",
  "report.photo_added": "Report photo added",
  "report.photo_removed": "Report photo removed",
};

function describe(a: ActivityRow): string {
  const d = a.details ?? {};
  const label = ACTION_LABELS[a.action] ?? a.action;
  const title = typeof d.title === "string" ? ` “${d.title}”` : "";
  const change = d.from && d.to ? `: ${String(d.from)} → ${String(d.to)}` : "";
  const auto = d.automatic ? " (automatic)" : "";
  if (a.action === "file.version_uploaded") return `${label}${title}: v${String(d.version)}`;
  if (a.action === "event.join_pin_changed" && d.revokedDevice) return `${label}: “${String(d.revokedDevice)}” was revoked`;
  if (a.action === "presentation.browser_paired") return `${label}: ${String(d.device)}`;
  if (a.action === "device.joined") return `${label}: ${String(d.device)}`;
  if (a.action === "device.left") return d.byComputer ? `${label}: ${String(d.device)} (from the desktop app)` : `${label}: ${String(d.device)} (joined “${String(d.joined)}”)`;
  if (a.action === "device.removed" || a.action === "device.assigned") return `${label}: ${String(d.device)}`;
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

  if (error)
    return (
      <div className="error">
        <AlertCircle />
        <span>{error}</span>
      </div>
    );
  if (!rows) return <div className="skeleton" style={{ height: 240 }} />;
  if (!rows.length)
    return (
      <div className="card empty">
        <Activity />
        <span>No activity yet.</span>
      </div>
    );
  return (
    <div className="card card-flush">
      <ul className="activity">
        {rows.map((a) => (
          <li key={a.id}>
            <span className="act-icon">{activityIcon(a.action)}</span>
            <span className="small">{describe(a)}</span>
            <span className="muted xsmall mono" style={{ textAlign: "right" }}>
              {a.userName ?? "system"} · {fmtDateTime(a.createdAt)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function activityIcon(action: string) {
  if (action.startsWith("file.")) return <FileText />;
  if (action.startsWith("checklist.")) return <CheckSquare />;
  if (action.startsWith("report.")) return <NotebookPen />;
  if (action.startsWith("presentation.") || action.startsWith("readiness.") || action.startsWith("event.devices")) return <MonitorPlay />;
  if (action.startsWith("item.")) return <ListOrdered />;
  return <Activity />;
}

/**
 * The event's side nav: the event (title, status, when and where, its status
 * changes) and every view, grouped. The three phases are the big entries;
 * their pages are listed under them; the event's other views follow.
 */
function EventSideNav({
  event,
  active,
  admin,
  counts,
  unread,
  online,
  onError,
}: {
  event: EventRow;
  active: Tab;
  admin: boolean;
  counts: Partial<Record<Tab, string>>;
  unread: boolean;
  online: boolean;
  onError: (m: string) => void;
}) {
  const href = (t: Tab) => `/events/${event.id}?tab=${t}`;
  const phase = phaseOf(active);
  const item = (t: Tab, icon: React.ReactNode, extra?: React.ReactNode) => (
    <Link key={t} href={href(t)} scroll={false} className={`nav-item ${active === t ? "active" : ""}`} aria-current={active === t ? "page" : undefined} title={TAB_LABELS[t]}>
      {icon}
      <span className="label">{TAB_LABELS[t]}</span>
      {counts[t] && <span className={`tab-count ${t === "updates" && unread ? "unread" : ""}`}>{counts[t]}</span>}
      {extra}
    </Link>
  );
  const phaseLink = (p: Exclude<Phase, "side">, to: Tab, icon: React.ReactNode, extra?: React.ReactNode) => (
    <Link href={href(to)} scroll={false} className={`phase-link ${phase === p ? "active" : ""}`} aria-current={phase === p && active === to ? "page" : undefined}>
      {icon}
      <span className="label">{PHASE_LABELS[p]}</span>
      {extra}
    </Link>
  );
  return (
    <nav className="event-nav" aria-label="This event" data-testid="event-nav">
      <div className="event-top">
        <Link href="/events" className="back-link">
          <ChevronLeft />
          All events
        </Link>
        <Link href={href("status")} scroll={false} className={`badge s-${event.status}`} title="Event status">
          {EVENT_STATUS_LABELS[event.status]}
        </Link>
      </div>
      <div className="event-id">
        <strong className="event-name">{event.title}</strong>
      </div>

      <div className="phase-stack">
        <div className="nav-group">
          {phaseLink("pre", "details", <ClipboardList />)}
          <div className="phase-items">
            {item("details", <Settings2 />)}
            {item("checklist", <CheckSquare />)}
            {item("files", <Files />)}
            {item("program", <ListOrdered />)}
          </div>
        </div>
        <div className="nav-group">
          {phaseLink("live", "live", <Radio />, online ? <span className="tab-live" title="A presentation computer is online" /> : null)}
          <div className="phase-items">{item("live", <MonitorPlay />)}</div>
        </div>
        <div className="nav-group">
          {phaseLink("post", "report", <NotebookPen />)}
          <div className="phase-items">
            {item("report", <NotebookPen />)}
            {item("activity", <Activity />)}
          </div>
        </div>
      </div>

      <div className="nav-group">
        <span className="group-label eyebrow">Event</span>
        {item("devices", <MonitorSmartphone />)}
        {item("people", <UsersRound />)}
        {item("updates", <Megaphone />)}
        {item("status", <Flag />)}
      </div>
    </nav>
  );
}

type ViewerTab = "program" | "people" | "updates";
const VIEWER_TABS: ViewerTab[] = ["program", "people", "updates"];

/**
 * What a viewer sees: the program with live timing, the event's people and
 * its updates (they can post). Read-only otherwise; no files or screens.
 */
function ViewerEvent({ id }: { id: string }) {
  const [ws, setWs] = useState<ViewerWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ViewerTab>(() => tabFromUrl(VIEWER_TABS) ?? "program");
  const [now, setNow] = useState(() => Date.now());
  const clockOffset = useRef(0);
  const feed = useEventUpdates(id, tab === "updates");

  const load = useCallback(async () => {
    try {
      const data = await api<ViewerWorkspace>(`/api/events/${id}`);
      clockOffset.current = Date.parse(data.serverTime) - Date.now();
      setWs(data);
      setNow(Date.now());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
    const poll = setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  const timeline = useMemo(() => (ws ? computeTimeline(ws.items, now + clockOffset.current) : null), [ws, now]);
  if (!ws || !timeline) {
    return error ? (
      <div className="error">
        <AlertCircle />
        <span>{error}</span>
      </div>
    ) : (
      <div className="stack-lg">
        <div className="skeleton" style={{ height: 40, width: "45%" }} />
        <div className="skeleton" style={{ height: 320 }} />
      </div>
    );
  }
  const { event } = ws;
  const tabs: { id: ViewerTab; label: string; icon: React.ReactNode; count?: string; unread?: boolean }[] = [
    { id: "program", label: "Program", icon: <ListOrdered />, count: String(ws.items.length) },
    { id: "people", label: "People", icon: <UsersRound />, count: ws.contacts.length ? String(ws.contacts.length) : undefined },
    { id: "updates", label: "Updates", icon: <Megaphone />, count: feed.unread ? String(feed.unread) : undefined, unread: feed.unread > 0 },
  ];

  return (
    <div className="stack-lg" data-testid="viewer-event">
      <div>
        <nav className="crumbs" aria-label="Breadcrumb">
          <Link href="/events">Events</Link>
          <ChevronRight />
          <span className="truncate">{event.title}</span>
        </nav>
        <div className="ws-header">
          <div className="stack-sm" style={{ minWidth: 0 }}>
            <div className="ws-title">
              <h1>{event.title}</h1>
              <span className={`badge s-${event.status}`}>{EVENT_STATUS_LABELS[event.status]}</span>
              <span className="badge badge-info no-dot">Viewer</span>
            </div>
            <div className="meta">
              <span>
                <Clock />
                {fmtDate(event.startsAt)} · {fmtTime(event.startsAt)}–{fmtTime(event.endsAt)}
              </span>
              {event.venue && (
                <span>
                  <MapPin />
                  {event.venue}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          <AlertCircle />
          <span className="alert-body">{error}</span>
          <button className="btn-sm btn-ghost btn-icon" aria-label="Dismiss" onClick={() => setError(null)}>
            <X />
          </button>
        </div>
      )}
      {feed.banner && tab !== "updates" && <ImportantBanner update={feed.banner} onOpen={() => setTab("updates")} onDismiss={() => feed.dismiss(feed.banner!.id)} />}
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)}>
            {t.icon}
            {t.label}
            {t.count && <span className={`tab-count ${t.unread ? "unread" : ""}`}>{t.count}</span>}
          </button>
        ))}
      </div>
      {tab === "program" && <LiveSummary ws={ws} timeline={timeline} />}
      {tab === "program" && (
        <ProgramList eventId={event.id} items={ws.items} files={[]} timeline={timeline} readOnly offline={false} defaultStart={toLocalInput(event.startsAt)} onChanged={load} onError={setError} />
      )}
      {tab === "people" && <PeoplePanel eventId={event.id} contacts={ws.contacts} canEdit={false} onChanged={load} onError={setError} />}
      {tab === "updates" && <UpdatesPanel eventId={event.id} updates={feed.updates} onPosted={feed.reload} onError={setError} />}
    </div>
  );
}
