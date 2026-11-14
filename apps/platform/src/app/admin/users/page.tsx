"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useMe } from "@/components/AppShell";
import { fmtDate } from "@/lib/format";
import type { UserRow } from "@/lib/types";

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
    try {
      await api(`/api/users/${u.id}`, { method: "PATCH", body: { isActive: !u.isActive } });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="stack">
      <h1>Users</h1>
      {error && <div className="error">{error}</div>}
      <div className="card" style={{ overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Created</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>{u.role}</td>
                <td>{fmtDate(u.createdAt)}</td>
                <td>{u.isActive ? "Active" : <span className="muted">Deactivated</span>}</td>
                <td>
                  {u.id !== me.id && (
                    <button className="btn-sm btn-ghost" onClick={() => toggle(u)}>
                      {u.isActive ? "Deactivate" : "Reactivate"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form className="card stack" onSubmit={create} style={{ maxWidth: 760 }}>
        <h2>Add user</h2>
        <fieldset disabled={busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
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
              Initial password (min 10 characters)
              <input type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={set("password")} />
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
  );
}
