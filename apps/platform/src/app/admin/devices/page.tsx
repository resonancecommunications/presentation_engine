"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, Monitor, MonitorCog, TabletSmartphone, Unlink } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useMe } from "@/components/AppShell";
import { fmtDateTime } from "@/lib/format";
import type { DeviceRow, PairedController } from "@/lib/types";
import { confirmDialog, PageHeader } from "@/components/ui";

/** Registration of presentation computers (Resonance Presentation Receiver). */
export default function DevicesPage() {
  const me = useMe();
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ devices: DeviceRow[] }>("/api/devices")
      .then((r) => setDevices(r.devices))
      .catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  if (me?.role !== "admin") return <div className="error">Administrator access required.</div>;

  async function register(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ device: DeviceRow; token: string }>("/api/devices", { body: { name } });
      setIssued({ name: r.device.name, token: r.token });
      setName("");
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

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

  const origin = typeof window === "undefined" ? "" : window.location.origin;

  return (
    <div>
      <PageHeader title="Presentation computers" subtitle="Computers running the Resonance desktop app. They join an event from the app with the event PIN (open joining in the event's Presentation tab); registering one here is only needed for setups without the app." />
      <div className="stack-lg">
        {error && (
          <div className="error">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}

        {issued && (
          <div className="card stack" style={{ borderColor: "var(--accent)" }}>
            <h3>Device token for “{issued.name}”</h3>
            <div className="notice">
              <AlertTriangle />
              <span>
                <strong>Copy this token now.</strong> It is shown only once. If it is lost, revoke the device and register it again.
              </span>
            </div>
            <div className="token-box">{issued.token}</div>
            <p className="muted small">On the presentation computer, run:</p>
            <div className="token-box">
              resonance-receiver configure --url {origin} --token {issued.token}
            </div>
            <div>
              <button className="btn-primary" onClick={() => setIssued(null)}>
                Done
              </button>
            </div>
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
                      <strong>No presentation computers yet</strong>
                      <span>Register one below, then configure the Receiver app with its token.</span>
                    </div>
                  </td>
                </tr>
              )}
              {devices.map((d) => {
                const tablets = d.revokedAt ? [] : (d.lastStatus?.paired ?? []).filter((c) => !c.operator);
                return (
                  <Fragment key={d.id}>
                    <tr>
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
                        {!d.revokedAt && (
                          <button className="btn-sm btn-danger" onClick={() => revoke(d)}>
                            Revoke
                          </button>
                        )}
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

        <form className="card stack-lg" onSubmit={register} style={{ maxWidth: 560 }}>
          <div className="card-head">
            <h3>
              <MonitorCog className="card-title-icon" /> Register manually (advanced)
            </h3>
          </div>
          <div className="add-row">
            <label className="grow">
              Name
              <input required maxLength={120} value={name} placeholder="e.g. Main stage laptop" onChange={(e) => setName(e.target.value)} />
            </label>
            <button className="btn-primary">Register</button>
          </div>
        </form>
      </div>
    </div>
  );
}
