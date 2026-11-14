"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useMe } from "@/components/AppShell";

export default function AccountPage() {
  const me = useMe();
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [confirmPassword, setConfirm] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) return setMsg({ ok: false, text: "New passwords do not match" });
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/auth/password", { body: { currentPassword, newPassword } });
      setCurrent("");
      setNew("");
      setConfirm("");
      setMsg({ ok: true, text: "Password changed. Other devices have been signed out." });
    } catch (err) {
      setMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: 520 }}>
      <h1>Account</h1>
      <div className="card muted">
        {me?.name} · {me?.email} · {me?.role === "admin" ? "Administrator" : "Event coordinator"}
      </div>
      <form className="card stack" onSubmit={submit}>
        <h2>Change password</h2>
        {msg && <div className={msg.ok ? "notice" : "error"}>{msg.text}</div>}
        <fieldset disabled={busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <label>
            Current password
            <input type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <label>
            New password (min 10 characters)
            <input type="password" autoComplete="new-password" minLength={10} required value={newPassword} onChange={(e) => setNew(e.target.value)} />
          </label>
          <label>
            Confirm new password
            <input type="password" autoComplete="new-password" minLength={10} required value={confirmPassword} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <div>
            <button className="btn-primary">Change password</button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}
