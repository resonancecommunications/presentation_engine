"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, KeyRound } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useMe } from "@/components/AppShell";
import { initials, PageHeader } from "@/components/ui";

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
    <div style={{ maxWidth: 620 }}>
      <PageHeader title="Account" />
      <div className="stack-lg">
        <div className="card row" style={{ gap: 14 }}>
          <span className="avatar" style={{ width: 48, height: 48, fontSize: "var(--text-sm)" }}>
            {initials(me?.name ?? "")}
          </span>
          <div className="grow">
            <div className="strong">{me?.name}</div>
            <div className="muted small">{me?.email}</div>
          </div>
          <span className="badge badge-accent no-dot">{me?.role === "admin" ? "Administrator" : "Event coordinator"}</span>
        </div>
        <form className="card stack-lg" onSubmit={submit}>
          <div className="card-head">
            <h3>
              <KeyRound className="card-title-icon" /> Change password
            </h3>
          </div>
          {msg && (
            <div className={msg.ok ? "alert alert-ok" : "error"}>
              {msg.ok ? <CheckCircle2 /> : <AlertCircle />}
              <span>{msg.text}</span>
            </div>
          )}
          <fieldset disabled={busy} className="stack">
            <label>
              Current password
              <input type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrent(e.target.value)} />
            </label>
            <div className="grid-2">
              <label>
                New password
                <input type="password" autoComplete="new-password" minLength={10} required value={newPassword} onChange={(e) => setNew(e.target.value)} />
                <span className="hint">At least 10 characters.</span>
              </label>
              <label>
                Confirm new password
                <input type="password" autoComplete="new-password" minLength={10} required value={confirmPassword} onChange={(e) => setConfirm(e.target.value)} />
              </label>
            </div>
            <div>
              <button className="btn-primary">Change password</button>
            </div>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
