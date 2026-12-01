"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, Ban, Copy, Monitor, MonitorCog, TabletSmartphone, Trash2, Unlink } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useMe, PageHeader } from "@/components/AppShell";
import { fmtDateTime } from "@/lib/format";
import type { DeviceRow, PairedController } from "@/lib/types";
import { confirmDialog, Drawer, Menu } from "@/components/ui";

/** Presentation devices (Resonance desktop app): status, paired tablets, revoke / delete, manual registration. */
export default function DevicesPage() {
  const me = useMe();
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [registering, setRegistering] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ devices: DeviceRow[] }>("/api/devices")
      .then((r) => setDevices(r.devices))
      .catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  if (me?.role !== "admin") return <div className="error">Administrator access required.</div>;

  async function revoke(d: DeviceRow) {
    if (
      !(await confirmDialog({
        title: `Revoke “${d.name}”?`,
        message:
          "It is disconnected from the platform, deletes the event files stored on it and unpairs its tablets. Events it was in get a new join PIN: to use it again, join an event from the desktop app with the new PIN. This cannot be undone.",
        confirmLabel: "Revoke",
        danger: true,
      }))
    )
      return;
    try {
      await api(`/api/devices/${d.id}`, {
        method: "PATCH",
        body: { revoked: true },
      });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function remove(d: DeviceRow) {
    if (
      !(await confirmDialog({
        title: `Delete “${d.name}”?`,
        message: d.revokedAt
          ? "It is removed from this list for good."
          : "It is revoked first: disconnected from the platform, its stored event files deleted and its tablets unpaired; events it was in get a new join PIN. Then it is removed from this list. To use it again, join an event from the desktop app.",
        confirmLabel: "Delete Device",
        danger: true,
      }))
    )
      return;
    try {
      await api(`/api/devices/${d.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function unpair(d: DeviceRow, c: PairedController) {
    if (
      !(await confirmDialog({
        title: `Unpair “${c.name}”?`,
        message: `It loses live control of “${d.name}” right away. It can be paired again with the PIN shown on the presentation computer.`,
        confirmLabel: "Unpair",
        danger: true,
      }))
    )
      return;
    setError(null);
    try {
      await api(`/api/devices/${d.id}/controllers/${c.id}`, {
        method: "DELETE",
      });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div>
      <PageHeader
        title="Presentation Devices"
        subtitle="Computers running the Resonance desktop app. They join events with the event PIN."
        actions={
          <button className="btn-primary" onClick={() => setRegistering(true)} data-testid="register-device">
            <MonitorCog />
            Register Device
          </button>
        }
      />
      <div className="stack-lg">
        {error && (
          <div className="error">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}

        <div className="card card-flush" style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Registered</th>
                <th>Last seen</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {devices.length === 0 && (
                <tr>
                  <td colSpan={5}>
                    <div className="empty">
                      <Monitor />
                      <strong>No presentation devices yet</strong>
                      <span>Computers appear here when they join an event from the desktop app. For setups without the app, use Register Device.</span>
                    </div>
                  </td>
                </tr>
              )}
              {devices.map((d) => {
                const tablets = d.revokedAt ? [] : (d.lastStatus?.paired ?? []).filter((c) => !c.operator);
                return (
                  <Fragment key={d.id}>
                    <tr data-testid="device-row">
                      <td>
                        <div className="row-nowrap" style={{ gap: 10 }}>
                          <span className="device-icon" style={{ width: 32, height: 32 }}>
                            <Monitor size={16} />
                          </span>
                          <span className="cell-strong">{d.name}</span>
                        </div>
                      </td>
                      <td className="muted">{fmtDateTime(d.createdAt)}</td>
                      <td className="muted">{d.lastSeenAt ? `${fmtDateTime(d.lastSeenAt)}${d.lastIp ? ` · ${d.lastIp}` : ""}` : "Never"}</td>
                      <td>{d.revokedAt ? <span className="badge s-archived">Revoked</span> : <span className="badge badge-ok">Active</span>}</td>
                      <td style={{ textAlign: "right" }}>
                        <Menu
                          label={`Options for ${d.name}`}
                          items={[
                            !d.revokedAt && { label: "Revoke", icon: <Ban />, onSelect: () => void revoke(d) },
                            { label: "Delete Device", icon: <Trash2 />, danger: true, separated: !d.revokedAt, onSelect: () => void remove(d) },
                          ]}
                        />
                      </td>
                    </tr>
                    {tablets.length > 0 && (
                      <tr className="sub-row" data-testid="paired-tablets">
                        <td colSpan={5}>
                          <div className="paired">
                            <span className="small muted">Paired tablets</span>
                            {tablets.map((c) => (
                              <span key={c.id} className="paired-chip">
                                <TabletSmartphone size={14} aria-hidden="true" />
                                <span className="small strong">{c.name}</span>
                                <span className="xsmall muted">since {fmtDateTime(c.createdAt)}</span>
                                <button className="btn-sm btn-ghost" aria-label={`Unpair ${c.name}`} onClick={() => unpair(d, c)}>
                                  <Unlink />
                                  Unpair
                                </button>
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

      </div>
      <Drawer open={registering} onClose={() => setRegistering(false)} title="Register a Device" testId="register-drawer">
        <RegisterDevice
          onRegistered={load}
          onClose={() => setRegistering(false)}
        />
      </Drawer>
    </div>
  );
}

/**
 * Advanced: registers a device by hand and shows its token once, for setups
 * without the desktop app's "Join an event" (the Receiver CLI).
 */
function RegisterDevice({ onRegistered, onClose }: { onRegistered: () => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const command = issued ? `resonance-receiver configure --url ${origin} --token ${issued.token}` : "";

  async function register(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ device: DeviceRow; token: string }>("/api/devices", { body: { name } });
      setIssued({ name: r.device.name, token: r.token });
      onRegistered();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (issued) {
    return (
      <div className="drawer-panel" data-testid="device-token">
        <div className="drawer-body">
          <div className="notice">
            <AlertTriangle />
            <span>
              <strong>Copy this token now.</strong> It is shown only once. If it is lost, delete “{issued.name}” and register it again.
            </span>
          </div>
          <div className="stack-sm">
            <span className="small strong">Device token for “{issued.name}”</span>
            <div className="token-box">{issued.token}</div>
          </div>
          <div className="stack-sm">
            <span className="small strong">On the presentation computer, run</span>
            <div className="token-box">{command}</div>
            <button type="button" className="btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => void navigator.clipboard?.writeText(command)}>
              <Copy />
              Copy Command
            </button>
          </div>
        </div>
        <div className="drawer-foot">
          <button className="btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="drawer-panel" onSubmit={register}>
      <div className="drawer-body">
        <p className="muted small" style={{ margin: 0 }}>
          Only needed for setups without the desktop app&apos;s “Join an event”. Registering gives a token for the Resonance Receiver command line.
        </p>
        {error && (
          <div className="error">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}
        <label>
          Name
          <input required autoFocus maxLength={120} value={name} placeholder="e.g. Main stage laptop" onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <div className="drawer-foot">
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn-primary" disabled={busy}>
          {busy ? "Registering…" : "Register"}
        </button>
      </div>
    </form>
  );
}
