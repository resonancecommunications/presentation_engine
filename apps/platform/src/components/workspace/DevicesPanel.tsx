"use client";

import { useCallback, useEffect, useState } from "react";
import { BellRing, Monitor, MonitorCog, MonitorX, Smartphone, Tablet, Unlink, UserMinus, UsersRound } from "lucide-react";
import { confirmDialog } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { DeviceRow, EventDeviceRow, PairedController, ViewerRow } from "@/lib/types";

/**
 * Administrators: everything connected to this event. Presentation computers
 * (assign, remove), the tablets paired with them for live control (unpair),
 * and the viewers with the devices they get notifications on (remove).
 */
export function DevicesPanel({
  eventId,
  assigned,
  allDevices,
  readOnly,
  onChanged,
  onError,
}: {
  eventId: string;
  assigned: EventDeviceRow[];
  allDevices: DeviceRow[];
  readOnly: boolean;
  onChanged: () => Promise<void>;
  onError: (m: string) => void;
}) {
  return (
    <div className="stack-lg" data-testid="devices-panel">
      <PresentationComputers eventId={eventId} assigned={assigned} allDevices={allDevices} readOnly={readOnly} onChanged={onChanged} onError={onError} />
      <Controllers assigned={assigned} onChanged={onChanged} onError={onError} />
      <Viewers eventId={eventId} onError={onError} />
    </div>
  );
}

function PresentationComputers({ eventId, assigned, allDevices, readOnly, onChanged, onError }: Parameters<typeof DevicesPanel>[0]) {
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // Refreshed when the editor opens: a computer may have been registered since the page loaded.
  const [fresh, setFresh] = useState<DeviceRow[] | null>(null);
  const available = (fresh ?? allDevices).filter((d) => !d.revokedAt && !assigned.some((a) => a.id === d.id));

  async function openEditor() {
    setSelected([]);
    setEditing(true);
    try {
      setFresh((await api<{ devices: DeviceRow[] }>("/api/devices")).devices);
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function assign() {
    try {
      if (selected.length) await api(`/api/events/${eventId}/devices`, { method: "POST", body: { deviceIds: selected } });
      setEditing(false);
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function remove(d: EventDeviceRow) {
    if (
      !(await confirmDialog({
        title: `Remove “${d.name}” from this event?`,
        message: "It stops presenting this event, deletes the event's files from the computer and goes back to “Join an event”. You can assign it again later.",
        confirmLabel: "Remove",
        danger: true,
      }))
    )
      return;
    try {
      await api(`/api/events/${eventId}/devices/${d.id}`, { method: "DELETE" });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <section className="stack">
      <div className="row">
        <h3 className="grow">Presentation computers</h3>
        {!readOnly && !editing && (
          <button className={assigned.length ? "btn-sm" : "btn-primary"} onClick={() => void openEditor()} data-testid="assign-device">
            <MonitorCog />
            {assigned.length ? "Assign another computer" : "Assign a presentation computer"}
          </button>
        )}
      </div>
      {editing && (
        <div className="card stack">
          <h3>Assign a presentation computer</h3>
          {available.length === 0 && (
            <p className="muted small">
              {assigned.length ? "Every registered computer is already on this event." : "No computers registered yet. Open joining in the Presentation tab so a computer can join from the desktop app."}
            </p>
          )}
          {available.map((d) => (
            <label key={d.id} className="check-label panel">
              <input type="checkbox" checked={selected.includes(d.id)} onChange={() => setSelected((s) => (s.includes(d.id) ? s.filter((x) => x !== d.id) : [...s, d.id]))} />
              {d.name}
            </label>
          ))}
          <div className="row">
            <button className="btn-primary" onClick={() => void assign()} disabled={!selected.length}>
              {selected.length > 1 ? `Assign ${selected.length} computers` : "Assign"}
            </button>
            <button className="btn-ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {assigned.length === 0 ? (
        <div className="card empty">
          <Monitor />
          <span>No presentation computer on this event.</span>
        </div>
      ) : (
        <div className="card card-flush" style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Computer</th>
                <th>Status</th>
                <th>Last seen</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {assigned.map((d) => (
                <tr key={d.id} data-testid="event-device">
                  <td>
                    <div className="row-nowrap">
                      <Monitor className="muted" />
                      <span>
                        <strong>{d.name}</strong>
                        {d.appVersion && <span className="muted xsmall"> · v{d.appVersion}</span>}
                      </span>
                    </div>
                  </td>
                  <td>
                    {d.revokedAt ? <span className="badge s-skipped">Revoked</span> : <span className={`badge ${d.online ? "badge-ok" : "s-pending"}`}>{d.online ? "Online" : "Offline"}</span>}
                  </td>
                  <td className="muted">{d.lastSeenAt ? fmtDateTime(d.lastSeenAt) : "Never"}</td>
                  <td style={{ textAlign: "right" }}>
                    {!readOnly && (
                      <button className="btn-sm btn-ghost" onClick={() => void remove(d)} data-testid="remove-device">
                        <MonitorX />
                        Remove from event
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Tablets and phones paired with the event's presentation computers (from their latest heartbeat). */
function Controllers({ assigned, onChanged, onError }: { assigned: EventDeviceRow[]; onChanged: () => Promise<void>; onError: (m: string) => void }) {
  const rows = assigned.filter((d) => !d.revokedAt).flatMap((d) => (d.lastStatus?.paired ?? []).filter((c) => !c.operator).map((c) => ({ computer: d, c })));

  async function unpair(d: EventDeviceRow, c: PairedController) {
    if (
      !(await confirmDialog({
        title: `Unpair “${c.name}”?`,
        message: `It loses live control of “${d.name}” right away. It can be paired again with the PIN or QR code on the presentation computer.`,
        confirmLabel: "Unpair",
        danger: true,
      }))
    )
      return;
    try {
      await api(`/api/devices/${d.id}/controllers/${c.id}`, { method: "DELETE" });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <section className="stack">
      <h3>Controllers</h3>
      <p className="muted small">Tablets, phones and browsers paired for live control with this event's presentation computers. Unpairing needs the computer to be online.</p>
      {rows.length === 0 ? (
        <div className="card empty">
          <Tablet />
          <span>No controllers paired. Pair one with the QR code on the presentation computer, or Share to device in the Presentation tab.</span>
        </div>
      ) : (
        <div className="card card-flush" style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Controller</th>
                <th>Paired with</th>
                <th>Since</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map(({ computer, c }) => (
                <tr key={`${computer.id}:${c.id}`} data-testid="event-controller">
                  <td>
                    <div className="row-nowrap">
                      <Tablet className="muted" />
                      <strong>{c.name}</strong>
                    </div>
                  </td>
                  <td className="muted">{computer.name}</td>
                  <td className="muted">{fmtDate(c.createdAt)}</td>
                  <td style={{ textAlign: "right" }}>
                    <button className="btn-sm btn-ghost" onClick={() => void unpair(computer, c)} disabled={!computer.online}>
                      <Unlink />
                      Unpair
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** "iPhone · Safari", "Mac · Chrome"… from a user agent (for the list only). */
function deviceLabel(ua: string | null): string {
  if (!ua) return "Browser";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${os} · ${browser}`;
}

function Viewers({ eventId, onError }: { eventId: string; onError: (m: string) => void }) {
  const [viewers, setViewers] = useState<ViewerRow[] | null>(null);
  const load = useCallback(async () => {
    try {
      setViewers((await api<{ viewers: ViewerRow[] }>(`/api/events/${eventId}/viewers`)).viewers);
    } catch (err) {
      onError(errorMessage(err));
    }
  }, [eventId, onError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function remove(v: ViewerRow) {
    if (!(await confirmDialog({ title: `Remove ${v.name}?`, message: "They lose access to this event and stop getting its notifications (their account stays).", confirmLabel: "Remove", danger: true }))) return;
    try {
      await api(`/api/events/${eventId}/viewers/${v.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <section className="stack">
      <h3>Viewers</h3>
      <p className="muted small">People who joined with the viewer QR code (People tab), and the devices they get this event's notifications on.</p>
      {viewers === null ? (
        <div className="skeleton" style={{ height: 80 }} />
      ) : viewers.length === 0 ? (
        <div className="card empty">
          <UsersRound />
          <span>No viewers yet. Invite them with the QR code in the People tab.</span>
        </div>
      ) : (
        <div className="card card-flush" style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Viewer</th>
                <th>Notification devices</th>
                <th>Joined</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {viewers.map((v) => (
                <tr key={v.id} data-testid="event-viewer">
                  <td>
                    <strong>{v.name}</strong>
                    {!v.isActive && <span className="badge s-archived" style={{ marginLeft: 6 }}>Deactivated</span>}
                    <div className="muted xsmall">{v.email}</div>
                  </td>
                  <td>
                    {v.devices.length === 0 ? (
                      <span className="muted small">None (sees updates in the app)</span>
                    ) : (
                      <div className="stack-sm" style={{ gap: 4 }}>
                        {v.devices.map((d) => (
                          <span key={d.id} className="row-nowrap small" title={d.userAgent ?? undefined}>
                            <Smartphone className="muted" />
                            {deviceLabel(d.userAgent)}
                            {d.lastOkAt && <span className="muted xsmall">· last notified {fmtDate(d.lastOkAt)}</span>}
                          </span>
                        ))}
                        {!v.notify && (
                          <span className="row-nowrap muted xsmall">
                            <BellRing /> Turned off for this event
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="muted">{fmtDate(v.joinedAt)}</td>
                  <td style={{ textAlign: "right" }}>
                    <button className="btn-sm btn-ghost" onClick={() => void remove(v)}>
                      <UserMinus />
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
