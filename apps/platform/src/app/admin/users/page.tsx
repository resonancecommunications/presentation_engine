"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, UserPlus } from "lucide-react";
import { USER_ROLE_LABELS } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { useMe } from "@/components/AppShell";
import { fmtDate } from "@/lib/format";
import type { UserRow } from "@/lib/types";
import { confirmDialog, initials, PageHeader } from "@/components/ui";

export default function UsersPage() {
  const me = useMe();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "coordinator" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<{ users: UserRow[] }>("/api/users").then((r) => setUsers(r.users)).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  if (me?.role !== "admin") return <div className="error">Administrator access required.</div>;

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/users", { body: form });
      setForm({ name: "", email: "", password: "", role: "coordinator" });
      load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(u: UserRow) {
    if (
      u.isActive &&
      !(await confirmDialog({ title: `Deactivate ${u.name}?`, message: "They are signed out and can no longer sign in. You can reactivate them later.", confirmLabel: "Deactivate", danger: true }))
    )
      return;
    try {
      await api(`/api/users/${u.id}`, { method: "PATCH", body: { isActive: !u.isActive } });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div>
      <PageHeader title="Users" subtitle="People who can sign in to plan and run events." />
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
                <th>Role</th>
                <th>Created</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>
                    <div className="row-nowrap" style={{ gap: 10 }}>
                      <span className="avatar">{initials(u.name)}</span>
                      <div>
                        <div className="cell-strong">
                          {u.name}
                          {u.id === me.id && <span className="muted"> (you)</span>}
                        </div>
                        <div className="muted xsmall">{u.email}</div>
                      </div>
                    </div>
                  </td>
                  <td>{USER_ROLE_LABELS[u.role as keyof typeof USER_ROLE_LABELS] ?? u.role}</td>
                  <td className="muted">{fmtDate(u.createdAt)}</td>
                  <td>{u.isActive ? <span className="badge badge-ok">Active</span> : <span className="badge s-archived">Deactivated</span>}</td>
                  <td style={{ textAlign: "right" }}>
                    {u.id !== me.id && (
                      <button className={`btn-sm ${u.isActive ? "btn-ghost" : ""}`} onClick={() => toggle(u)}>
                        {u.isActive ? "Deactivate" : "Reactivate"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <form className="card stack-lg" onSubmit={create} style={{ maxWidth: 760 }}>
          <div className="card-head">
            <h3>
              <UserPlus className="card-title-icon" /> Add user
            </h3>
          </div>
          <fieldset disabled={busy} className="stack">
            <div className="grid-2">
              <label>
                Name
                <input required value={form.name} onChange={set("name")} />
              </label>
              <label>
                Email
                <input type="email" required value={form.email} onChange={set("email")} />
              </label>
              <label>
                Initial password
                <input type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={set("password")} />
                <span className="hint">At least 10 characters. Share it privately.</span>
              </label>
              <label>
                Role
                <select value={form.role} onChange={set("role")}>
                  <option value="coordinator">Event coordinator</option>
                  <option value="admin">Administrator</option>
                </select>
              </label>
            </div>
            <div>
              <button className="btn-primary">Create user</button>
            </div>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
