"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, ExternalLink, KeyRound, LogIn, Monitor, MonitorCog, MonitorX, QrCode, RefreshCw, X } from "lucide-react";
import { TransitionVideo } from "@/components/TransitionVideo";
import { useMe } from "@/components/AppShell";
import { confirmDialog } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import type { DeviceRow, EventDeviceRow, FileRow, TransitionVideoInfo } from "@/lib/types";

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
  // Computers that could be added: active and not on the event yet (removing one is the card's button).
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

  async function save() {
    try {
      if (selected.length) await api(`/api/events/${eventId}/devices`, { method: "POST", body: { deviceIds: selected } });
      setEditing(false);
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <div className="stack-lg">
      <JoinCard eventId={eventId} readOnly={readOnly} onError={onError} />
      <TransitionCard eventId={eventId} readOnly={readOnly} onError={onError} />

      {assigned.length === 0 && !editing && (
        <div className="card empty">
          <Monitor />
          <strong>No presentation computer assigned</strong>
          <span>Open joining above and give the PIN to the technician: the computer joins from the desktop app. Or assign a registered computer below.</span>
        </div>
      )}

      {assigned.map((d) => (
        <DeviceCard key={d.id} device={d} eventId={eventId} files={files} onRemove={readOnly ? undefined : () => void remove(d)} />
      ))}

      {!readOnly &&
        (editing ? (
          <div className="card stack">
            <h3>Assign a presentation computer</h3>
            {available.length === 0 && (
              <p className="muted small">
                {assigned.length ? "Every registered computer is already on this event." : "No computers registered yet. Open joining above so a computer can join from the desktop app."}
              </p>
            )}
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
              <button className="btn-primary" onClick={save} disabled={!selected.length}>
                {selected.length > 1 ? `Assign ${selected.length} computers` : "Assign"}
              </button>
              <button className="btn-ghost" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div>
            <button className={assigned.length ? "" : "btn-primary"} onClick={() => void openEditor()} data-testid="assign-device">
              <MonitorCog />
              {assigned.length ? "Assign another computer" : "Assign a presentation computer"}
            </button>
          </div>
        ))}
    </div>
  );
}

function DeviceCard({ device: d, eventId, files, onRemove }: { device: EventDeviceRow; eventId: string; files: FileRow[]; onRemove?: () => void }) {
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
            <span className="grow" />
            {onRemove && (
              <button className="btn-sm btn-ghost" onClick={onRemove} data-testid="remove-device">
                <MonitorX />
                Remove from event
              </button>
            )}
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

      <LiveControl device={d} eventId={eventId} />
    </div>
  );
}

type LiveLink = { host: string; url: string };

/** A random id this browser keeps, so opening live control again replaces its earlier pairing. */
function browserId(): string {
  try {
    let id = localStorage.getItem("resonance.browserId");
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem("resonance.browserId", id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/**
 * Live control of a presentation computer: open it in this browser, already
 * paired (the platform checks the person's access), or share it to a tablet or
 * phone with a QR code that pairs with the computer's PIN. The control page is
 * served by the computer on the venue network.
 */
function LiveControl({ device: d, eventId }: { device: EventDeviceRow; eventId: string }) {
  const [busy, setBusy] = useState<"open" | "share" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [share, setShare] = useState<{ pin: string; links: LiveLink[] } | null>(null);
  const hosts = (d.controlUrls ?? []).map((u) => new URL(u).host);
  const [host, setHost] = useState<string | null>(null);
  const chosen = host && hosts.includes(host) ? host : (hosts[0] ?? null);
  const pick = (links: LiveLink[]) => links.find((l) => l.host === chosen) ?? links[0]!;

  const request = (mode: "open" | "share") =>
    api<{ pin?: string; links: LiveLink[] }>(`/api/events/${eventId}/devices/${d.id}/live-control`, { method: "POST", body: { mode, ...(mode === "open" ? { browserId: browserId() } : {}) } });

  async function openHere() {
    setError(null);
    setBusy("open");
    // Opened now, while the click counts, or the browser blocks the new tab.
    const tab = window.open("", "_blank");
    if (tab) tab.document.title = "Opening live control…";
    try {
      const { links } = await request("open");
      const url = pick(links).url;
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else window.location.href = url;
    } catch (err) {
      tab?.close();
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function openShare() {
    setError(null);
    setBusy("share");
    try {
      const r = await request("share");
      setShare({ pin: r.pin ?? "", links: r.links });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (!d.online || !hosts.length) {
    return <span className="muted small">Live control becomes available here when the presentation computer is running and online.</span>;
  }
  if (!d.relayConnected) {
    // No platform connection right now: the plain address still works on the venue network (pair with the PIN).
    return (
      <div className="stack-sm">
        <span className="muted small">The presentation computer is not connected to the platform right now. On the venue network, open live control and pair with the PIN shown on the computer.</span>
        <div className="row">
          {(d.controlUrls ?? []).map((u) => (
            <a key={u} className="btn" href={u} target="_blank" rel="noreferrer">
              <ExternalLink />
              {new URL(u).host}
            </a>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="stack-sm">
      <span className="muted small">Live control works on the venue network. Open it here, or share it to a tablet or phone.</span>
      {hosts.length > 1 && (
        <div className="filter-chips" role="group" aria-label="Network address">
          {hosts.map((h) => (
            <button key={h} aria-pressed={h === chosen} onClick={() => setHost(h)}>
              {h}
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <button className="btn-dark" onClick={() => void openHere()} disabled={busy !== null} data-testid="open-live-control">
          <ExternalLink />
          {busy === "open" ? "Opening…" : "Open live control"}
        </button>
        <button onClick={() => void openShare()} disabled={busy !== null} data-testid="share-live-control">
          <QrCode />
          {busy === "share" ? "Getting the code…" : "Share to device"}
        </button>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {share && <ShareDialog device={d.name} pin={share.pin} link={pick(share.links)} onClose={() => setShare(null)} />}
    </div>
  );
}

/** QR code a tablet or phone scans to open live control with the PIN filled in. */
function ShareDialog({ device, pin, link, onClose }: { device: string; pin: string; link: LiveLink; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  useEffect(() => {
    let live = true;
    void import("qrcode").then((QR) =>
      QR.toString(link.url, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#03140f", light: "#ffffff" } }).then((s) => live && setSvg(s)),
    );
    return () => {
      live = false;
    };
  }, [link.url]);
  return (
    <dialog ref={ref} className="dialog share-dialog" onCancel={(e) => (e.preventDefault(), onClose())} data-testid="share-dialog">
      <div className="dialog-body stack">
        <div className="row">
          <h3 className="grow">Share live control</h3>
          <button className="btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            <X />
          </button>
        </div>
        <p className="text-2">Scan with the camera of a tablet or phone on the venue network. It opens live control for “{device}” with the PIN filled in: name the device, then tap Pair.</p>
        {/* Generated here from the link, by the qrcode library. */}
        <div className="share-qr" role="img" aria-label={`QR code for ${link.host}`} dangerouslySetInnerHTML={svg ? { __html: svg } : undefined} />
        <div className="stack-sm" style={{ alignItems: "center" }}>
          <span className="muted small">Or open {link.host}/control and enter the PIN</span>
          <span className="join-pin">{pin}</span>
        </div>
      </div>
    </dialog>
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
interface EventTransition {
  mode: "default" | "custom" | "off";
  own: TransitionVideoInfo | null;
  default: TransitionVideoInfo | null;
}

/**
 * The transition video played on screen when the program moves to another
 * item: the default (Admin → Branding), this event's own video (administrators
 * upload it) or none.
 */
function TransitionCard({ eventId, readOnly, onError }: { eventId: string; readOnly: boolean; onError: (m: string) => void }) {
  const me = useMe();
  const admin = me?.role === "admin";
  const [t, setT] = useState<EventTransition | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setT((await api<{ transition: EventTransition }>(`/api/events/${eventId}/transition`)).transition);
    } catch (err) {
      onError(errorMessage(err));
    }
  }, [eventId, onError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function setMode(mode: EventTransition["mode"]) {
    setBusy(true);
    try {
      setT((await api<{ transition: EventTransition }>(`/api/events/${eventId}/transition`, { method: "PATCH", body: { mode } })).transition);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!t) return null;
  const options: { mode: EventTransition["mode"]; label: string; hint: string; disabled?: boolean }[] = [
    { mode: "default", label: "Default", hint: t.default ? t.default.originalName : "No default uploaded yet (Admin → Branding)" },
    { mode: "custom", label: "This event's own", hint: t.own ? t.own.originalName : admin ? "Upload a video below" : "An administrator uploads it", disabled: !t.own || !admin },
    { mode: "off", label: "Off", hint: "No transition between items" },
  ];
  return (
    <section className="card stack" data-testid="transition-card">
      <div className="card-head">
        <h3>
          <Clapperboard className="card-title-icon" /> Transition between items
        </h3>
      </div>
      <p className="muted small">Plays full screen on the presentation computer when the program moves to another item, while the next file opens underneath.</p>
      <div className="stack-sm" role="radiogroup" aria-label="Transition video">
        {options.map((o) => (
          <label key={o.mode} className="check-label panel">
            <input type="radio" name={`transition-${eventId}`} checked={t.mode === o.mode} disabled={readOnly || busy || o.disabled} onChange={() => void setMode(o.mode)} />
            <span className="stack-sm" style={{ gap: 0 }}>
              <strong>{o.label}</strong>
              <span className="muted small">{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {admin && !readOnly && (
        <details open={t.mode === "custom"}>
          <summary className="small">This event's own video</summary>
          <div style={{ marginTop: 10 }}>
            <TransitionVideo
              video={t.own}
              previewUrl={t.own ? `/api/transitions/${t.own.id}/content` : null}
              uploadUrl={`/api/events/${eventId}/transition`}
              canEdit
              onUploaded={load}
              onRemove={async () => {
                setT((await api<{ transition: EventTransition }>(`/api/events/${eventId}/transition`, { method: "DELETE" })).transition);
              }}
              onError={onError}
            />
          </div>
        </details>
      )}
    </section>
  );
}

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
