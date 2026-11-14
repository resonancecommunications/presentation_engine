"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useMe } from "@/components/AppShell";
import { fmtDateTime } from "@/lib/format";
import type { DeviceRow } from "@/lib/types";

/** Registration of presentation computers (Resonance Presentation Receiver). */
export default function DevicesPage() {
  const me = useMe();
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ devices: DeviceRow[] }>("/api/devices").then((r) => setDevices(r.devices)).catch((e) => setError(errorMessage(e)));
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
    if (!confirm(`Revoke "${d.name}"? It will no longer be able to download event files.`)) return;
    try {
      await api(`/api/devices/${d.id}`, { method: "PATCH", body: { revoked: true } });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const origin = typeof window === "undefined" ? "" : window.location.origin;

  return (
    <div className="stack">
      <h1>Presentation computers</h1>
      {error && <div className="error">{error}</div>}

      {issued && (
        <div className="card stack">
          <h2>Device token for “{issued.name}”</h2>
          <p className="notice">Copy this token now. It is shown only once and cannot be recovered — revoke and re-register if it is lost.</p>
          <div className="token-box">{issued.token}</div>
          <p className="muted small">On the presentation computer run:</p>
          <div className="token-box small">
            resonance-receiver configure --url {origin} --token {issued.token}
          </div>
          <div>
            <button onClick={() => setIssued(null)}>Done</button>
          </div>
        </div>
      )}

      <div className="card" style={{ overflowX: "auto" }}>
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
                <td colSpan={5} className="muted">
                  No devices registered.
                </td>
              </tr>
            )}
            {devices.map((d) => (
              <tr key={d.id}>
                <td>{d.name}</td>
                <td>{fmtDateTime(d.createdAt)}</td>
                <td>{d.lastSeenAt ? `${fmtDateTime(d.lastSeenAt)}${d.lastIp ? ` · ${d.lastIp}` : ""}` : "never"}</td>
                <td>{d.revokedAt ? <span className="muted">Revoked</span> : "Active"}</td>
                <td>
                  {!d.revokedAt && (
                    <button className="btn-sm btn-danger" onClick={() => revoke(d)}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <form className="card stack" onSubmit={register} style={{ maxWidth: 520 }}>
        <h2>Register a presentation computer</h2>
        <label>
          Name
          <input required maxLength={120} value={name} placeholder="e.g. Main stage laptop" onChange={(e) => setName(e.target.value)} />
        </label>
        <div>
          <button className="btn-primary">Register device</button>
        </div>
      </form>
    </div>
  );
}
