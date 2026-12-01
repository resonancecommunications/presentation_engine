"use client";

import { TopbarActions } from "@/components/AppShell";
import { useCallback, useEffect, useState } from "react";
import { BellRing, Copy, Monitor, MonitorCog, MonitorX, QrCode, RefreshCw, Smartphone, Tablet, Unlink, UserMinus, UsersRound, X } from "lucide-react";
import { confirmDialog } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import type { DeviceRow, EventDeviceRow, FileRow, PairedController, ViewerRow } from "@/lib/types";
import { DeviceCard, JoinCard } from "./PresentationPanel";

/**
 * Everything connected to this event: joining from the desktop app, the
 * presentation computers (status, live control; administrators assign and
 * remove them), the tablets paired with them (unpair) and the viewers with
 * the devices they get notifications on (administrators).
 */
export function DevicesPanel({
  eventId,
  assigned,
  allDevices,
  files,
  admin,
  readOnly,
  onChanged,
  onError,
}: {
  eventId: string;
  assigned: EventDeviceRow[];
  allDevices: DeviceRow[];
  files: FileRow[];
  admin: boolean;
  readOnly: boolean;
  onChanged: () => Promise<void>;
  onError: (m: string) => void;
}) {
  return (
    <div className="stack-lg" data-testid="devices-panel">
      <JoinCard eventId={eventId} readOnly={readOnly} onError={onError} />
      <PresentationComputers eventId={eventId} assigned={assigned} allDevices={allDevices} files={files} admin={admin} readOnly={readOnly} onChanged={onChanged} onError={onError} />
      {admin && <Controllers assigned={assigned} onChanged={onChanged} onError={onError} />}
      {admin && <Viewers eventId={eventId} onError={onError} />}
    </div>
  );
}

function PresentationComputers({ eventId, assigned, allDevices, files, admin, readOnly, onChanged, onError }: Parameters<typeof DevicesPanel>[0]) {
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
        <h3 className="grow">Presentation Computers</h3>
        {admin && !readOnly && !editing && (
          <TopbarActions>
          <button className="btn-primary" onClick={() => void openEditor()} data-testid="assign-device">
            <MonitorCog />
            Assign Computer
          </button>
          </TopbarActions>
        )}
      </div>
      {editing && (
        <div className="card stack">
          <h3>Assign a Presentation Computer</h3>
          {available.length === 0 && (
            <p className="muted small">
              {assigned.length ? "Every registered computer is already on this event." : "No computers registered yet. Use Open Joining above so a computer can join from the desktop app."}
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
          <strong>No presentation computer on this event</strong>
          <span>Use Open Joining above and give the PIN to the technician: the computer joins from the desktop app.{admin ? " Or assign a registered computer." : ""}</span>
        </div>
      ) : (
        assigned.map((d) => (
          <DeviceCard
            key={d.id}
            device={d}
            eventId={eventId}
            files={files}
            actions={
              admin && !readOnly ? (
                <button className="btn-sm btn-ghost" onClick={() => void remove(d)} data-testid="remove-device">
                  <MonitorX />
                  Remove from Event
                </button>
              ) : undefined
            }
          />
        ))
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
          <span>No controllers paired. Pair one with the QR code on the presentation computer, or Share to Device on its card above.</span>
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

interface InviteStatus {
  open: boolean;
  token?: string | null;
  openedAt: string | null;
}

/** Viewers: the QR code they scan to join (administrators open, renew and close it), and who joined with their devices. */
function Viewers({ eventId, onError }: { eventId: string; onError: (m: string) => void }) {
  const [viewers, setViewers] = useState<ViewerRow[] | null>(null);
  const [invite, setInvite] = useState<InviteStatus | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [i, v] = await Promise.all([
        api<{ invite: InviteStatus }>(`/api/events/${eventId}/viewers/invite`),
        api<{ viewers: ViewerRow[] }>(`/api/events/${eventId}/viewers`),
      ]);
      setInvite(i.invite);
      setViewers(v.viewers);
    } catch (err) {
      onError(errorMessage(err));
    }
  }, [eventId, onError]);
  useEffect(() => {
    void load();
  }, [load]);

  const link = invite?.token ? `${window.location.origin}/v/${invite.token}` : null;
  useEffect(() => {
    if (!link) return setQr(null);
    let live = true;
    void import("qrcode").then((QR) =>
      QR.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#03140f", light: "#ffffff" } }).then((s) => live && setQr(s)),
    );
    return () => {
      live = false;
    };
  }, [link]);

  async function act(method: "POST" | "DELETE", renew = false) {
    if (renew && !(await confirmDialog({ title: "Make a new QR code?", message: "The current QR code and link stop working. Viewers who already joined keep their access.", confirmLabel: "New Code" }))) return;
    setBusy(true);
    try {
      setInvite((await api<{ invite: InviteStatus }>(`/api/events/${eventId}/viewers/invite`, { method, ...(renew ? { body: { renew: true } } : {}) })).invite);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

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
    <section className="stack" data-testid="viewers">
      <div className="row">
        <h3 className="grow">Viewers</h3>
        {invite?.open ? (
          <button className="btn-sm btn-ghost" disabled={busy} onClick={() => void act("DELETE")}>
            <X />
            Close Invite
          </button>
        ) : (
          <button className="btn-sm" disabled={busy || !invite} onClick={() => void act("POST")}>
            <QrCode />
            Invite Viewers
          </button>
        )}
      </div>
      <p className="muted small">
        Viewers see this event&apos;s program, people and updates, and can post updates. They can&apos;t change anything or control the screens. Below: who joined with the QR
        code, and the devices they get this event&apos;s notifications on.
      </p>
      {invite?.open && link && (
        <div className="card invite-card">
          {/* Generated here from the link, by the qrcode library. */}
          <div className="share-qr" role="img" aria-label="QR code to join as a viewer" dangerouslySetInnerHTML={qr ? { __html: qr } : undefined} data-testid="viewer-qr" />
          <div className="stack-sm" style={{ minWidth: 0 }}>
            <strong>Scan to Join as a Viewer</strong>
            <span className="muted small">Show this code on screen or print it. People scan it with their phone camera, create a viewer account (or sign in) and land on this event.</span>
            <code className="invite-link" data-testid="viewer-link">
              {link}
            </code>
            <div className="row">
              <button className="btn-sm" onClick={() => void navigator.clipboard?.writeText(link)}>
                <Copy />
                Copy Link
              </button>
              <button className="btn-sm" disabled={busy} onClick={() => void act("POST", true)}>
                <RefreshCw />
                New Code
              </button>
            </div>
          </div>
        </div>
      )}
      {viewers === null ? (
        <div className="skeleton" style={{ height: 80 }} />
      ) : viewers.length === 0 ? (
        <div className="card empty">
          <UsersRound />
          <span>No viewers yet. Use Invite Viewers above and show them the QR code.</span>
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
