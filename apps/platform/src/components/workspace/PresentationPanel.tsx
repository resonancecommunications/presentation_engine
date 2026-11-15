"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, KeyRound, LogIn, Monitor, MonitorCog, RefreshCw, Settings2 } from "lucide-react";
import { useMe } from "@/components/AppShell";
import { confirmDialog } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import type { DeviceRow, EventDeviceRow, FileRow } from "@/lib/types";

/**
 * Presentation computers for this event: assignment, live status from the
 * receiver heartbeat, and the link to the receiver's live-control page
 * (served by the receiver on the venue network, so it works offline).
 */
export function PresentationPanel({
  eventId,
  assigned,
  allDevices,
  files,
  readOnly,
  onChanged,
  onError,
}: {
  eventId: string;
  assigned: EventDeviceRow[];
  allDevices: DeviceRow[];
  files: FileRow[];
  readOnly: boolean;
  onChanged: () => Promise<void>;
  onError: (m: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // Refreshed when the editor opens: a computer may have been registered since the page loaded.
  const [fresh, setFresh] = useState<DeviceRow[] | null>(null);
  const available = (fresh ?? allDevices).filter((d) => !d.revokedAt);

  async function openEditor() {
    setSelected(assigned.map((d) => d.id));
    setEditing(true);
    try {
      setFresh((await api<{ devices: DeviceRow[] }>("/api/devices")).devices);
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function save() {
    try {
      await api(`/api/events/${eventId}/devices`, { method: "PUT", body: { deviceIds: selected } });
      setEditing(false);
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <div className="stack-lg">
      <JoinCard eventId={eventId} readOnly={readOnly} onError={onError} />

      {assigned.length === 0 && !editing && (
        <div className="card empty">
          <Monitor />
          <strong>No presentation computer assigned</strong>
          <span>Open joining above and give the PIN to the technician: the computer joins from the desktop app. Or assign a registered computer below.</span>
        </div>
      )}

      {assigned.map((d) => (
        <DeviceCard key={d.id} device={d} eventId={eventId} files={files} />
      ))}

      {!readOnly &&
        (editing ? (
          <div className="card stack">
            <h3>Assign presentation computers</h3>
            {available.length === 0 && <p className="muted small">No devices registered yet — an administrator can add one under Devices.</p>}
            {available.map((d) => (
              <label key={d.id} className="check-label panel">
                <input
                  type="checkbox"
                  checked={selected.includes(d.id)}
                  onChange={() => setSelected((s) => (s.includes(d.id) ? s.filter((x) => x !== d.id) : [...s, d.id]))}
                />
                {d.name}
              </label>
            ))}
            <div className="row">
              <button className="btn-primary" onClick={save}>
                Save
              </button>
              <button className="btn-ghost" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div>
            <button className={assigned.length ? "" : "btn-primary"} onClick={() => void openEditor()}>
              {assigned.length ? <Settings2 /> : <MonitorCog />}
              {assigned.length ? "Change assigned computers" : "Assign a presentation computer"}
            </button>
          </div>
        ))}
    </div>
  );
}

function DeviceCard({ device: d, eventId, files }: { device: EventDeviceRow; eventId: string; files: FileRow[] }) {
  const s = d.lastStatus;
  const ev = s?.events?.find((e) => e.id === eventId);
  const syncedHere = files.filter((f) => f.sync.some((x) => x.deviceId === d.id && x.isCurrent && x.status === "synced")).length;
  const screens = s?.display?.screens;
  const external = screens?.some((x) => x.presentation && !x.primary);

  return (
    <div className="card stack device-card">
      <div className="row" style={{ gap: 12 }}>
        <span className="device-icon">
          <Monitor />
        </span>
        <div className="grow">
          <div className="row">
            <span className="item-title">{d.name}</span>
            <span className={`badge ${d.online ? "badge-ok" : "s-pending"}`}>{d.online ? "Online" : "Offline"}</span>
            {d.revokedAt && <span className="badge s-skipped">Revoked</span>}
          </div>
          <span className="muted small">
            {d.lastSeenAt ? `Last seen ${fmtDateTime(d.lastSeenAt)}` : "Never connected"}
            {d.appVersion ? ` · Receiver v${d.appVersion}` : ""}
          </span>
        </div>
      </div>

      <div className="stats">
        <div className="stat">
          <div className="k">Event files</div>
          <div className={`v ${files.length && syncedHere === files.length ? "early" : files.length ? "late" : ""}`}>
            {syncedHere}/{files.length} synced
          </div>
        </div>
        <div className="stat">
          <div className="k">Readiness</div>
          <div className={`v ${ev?.ready ? "early" : "late"}`}>{ev ? (ev.ready ? "Ready" : "Not ready") : "Not synced yet"}</div>
        </div>
        <div className="stat">
          <div className="k">Display</div>
          <div className={`v ${s?.display?.connected ? (s.display.needsInteraction ? "late" : "early") : "late"}`}>
            {!s?.display ? "—" : !s.display.connected ? "Not connected" : s.display.needsInteraction ? "Needs a click" : external ? "External screen" : "Connected"}
          </div>
        </div>
        <div className="stat">
          <div className="k">Showing</div>
          <div className="v">
            {s?.holding?.active ? "Holding screen" : s?.current ? `${s.current.name}${s.current.pageCount ? ` (${s.current.page}/${s.current.pageCount})` : ""}` : "—"}
          </div>
        </div>
      </div>

      {d.online && d.controlUrls?.length ? (
        <div className="stack-sm">
          <span className="muted small">Live control: open it on a tablet on the venue network, then pair once with the PIN shown on the presentation computer.</span>
          <div className="row">
            {d.controlUrls.map((u) => (
              <a key={u} className="btn btn-dark" href={u} target="_blank" rel="noreferrer">
                <ExternalLink />
                Open live control · {new URL(u).host}
              </a>
            ))}
          </div>
        </div>
      ) : (
        <span className="muted small">Live control becomes available here when the presentation computer is running and online.</span>
      )}
    </div>
  );
}

interface JoinStatus {
  open: boolean;
  pin?: string | null;
  openedAt: string | null;
  closedReason?: "ended" | "completed" | "too_many_attempts" | null;
}

/**
 * Joining from the desktop app: an administrator opens joining and reads the
 * PIN out to the technician, who picks this event in the app and enters it.
 * Coordinators see whether joining is open, never the PIN.
 */
function JoinCard({ eventId, readOnly, onError }: { eventId: string; readOnly: boolean; onError: (m: string) => void }) {
  const me = useMe();
  const admin = me?.role === "admin";
  const [join, setJoin] = useState<JoinStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setJoin((await api<{ join: JoinStatus }>(`/api/events/${eventId}/join`)).join);
    } catch (err) {
      onError(errorMessage(err));
    }
  }, [eventId, onError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function act(method: "POST" | "DELETE", body?: unknown) {
    setBusy(true);
    try {
      setJoin((await api<{ join: JoinStatus }>(`/api/events/${eventId}/join`, { method, ...(body ? { body } : {}) })).join);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!join) return null;
  const reason =
    join.closedReason === "too_many_attempts"
      ? "Joining closed after too many wrong PINs. Make a new PIN to reopen it."
      : join.closedReason === "completed"
        ? "The event is complete: computers can no longer join."
        : join.closedReason === "ended"
          ? "The event has ended: computers can no longer join."
          : null;

  return (
    <div className="card stack" data-testid="join-card">
      <div className="card-head">
        <h3>
          <LogIn className="card-title-icon" /> Join from the desktop app
        </h3>
        <span className={`badge ${join.open ? "badge-ok" : "no-dot"}`}>{join.open ? "Open" : "Closed"}</span>
      </div>
      {join.open && admin && join.pin ? (
        <>
          <p className="muted small">In the Resonance desktop app on the presentation computer, choose this event and enter this PIN. Computers on the same network find the event automatically.</p>
          <div className="join-pin" data-testid="join-pin" aria-label={`Event PIN ${join.pin.split("").join(" ")}`}>
            {join.pin}
          </div>
          {!readOnly && (
            <div className="row">
              <button
                className="btn-sm"
                disabled={busy}
                onClick={async () => {
                  if (await confirmDialog({ title: "Make a new PIN?", message: "The current PIN stops working. Computers that already joined stay in the event.", confirmLabel: "New PIN" })) void act("POST", { renew: true });
                }}
              >
                <RefreshCw />
                New PIN
              </button>
              <button className="btn-sm btn-ghost" disabled={busy} onClick={() => void act("DELETE")}>
                Close joining
              </button>
            </div>
          )}
        </>
      ) : join.open ? (
        <p className="muted small">
          <KeyRound size={14} style={{ verticalAlign: "-2px" }} /> Presentation computers can join this event from the desktop app. Ask an administrator for the PIN.
        </p>
      ) : (
        <>
          <p className="muted small">{reason ?? (admin ? "Open joining to give a presentation computer a PIN. It closes automatically after the event." : "An administrator can open joining so a presentation computer joins from the desktop app.")}</p>
          {admin && !readOnly && join.closedReason !== "completed" && join.closedReason !== "ended" && (
            <div>
              <button className="btn-primary btn-sm" disabled={busy} onClick={() => void act("POST", join.closedReason === "too_many_attempts" ? { renew: true } : undefined)}>
                <KeyRound />
                {join.closedReason === "too_many_attempts" ? "Make a new PIN" : "Open joining"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
