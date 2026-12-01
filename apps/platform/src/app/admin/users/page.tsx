"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Eye, EyeOff, ImageUp, KeyRound, Pencil, Trash2, UserCheck, UserPlus, UserX } from "lucide-react";
import { USER_ROLE_LABELS, USER_ROLES, type UserRole } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { PageHeader, useMe } from "@/components/AppShell";
import { fmtDate } from "@/lib/format";
import type { UserRow } from "@/lib/types";
import { Avatar, confirmDialog, Drawer, Menu } from "@/components/ui";

const ROLE_HINTS: Record<UserRole, string> = {
  admin: "Sets up events, users and computers.",
  coordinator: "Runs events: program, files, live control.",
  viewer: "Sees the events they joined; can't change anything.",
};

export default function UsersPage() {
  const me = useMe();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The drawer: a new user, or the user being edited.
  const [drawer, setDrawer] = useState<UserRow | "new" | null>(null);
  const [passwordFor, setPasswordFor] = useState<UserRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ users: UserRow[] }>("/api/users").then((r) => setUsers(r.users)).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  if (me && me.role !== "admin") return <div className="error">Administrator access required.</div>;

  async function setActive(u: UserRow, isActive: boolean) {
    if (
      !isActive &&
      !(await confirmDialog({ title: `Deactivate ${u.name}?`, message: "They are signed out and can no longer sign in. You can reactivate them later.", confirmLabel: "Deactivate", danger: true }))
    )
      return;
    try {
      await api(`/api/users/${u.id}`, { method: "PATCH", body: { isActive } });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function remove(u: UserRow) {
    if (
      !(await confirmDialog({
        title: `Delete ${u.name}?`,
        message: "Their account is deleted permanently and they are signed out. What they did (activity, ticks, uploads, updates) stays, without their name; events they coordinate are left without a coordinator. To keep the account, deactivate it instead.",
        confirmLabel: "Delete User",
        danger: true,
      }))
    )
      return;
    try {
      await api(`/api/users/${u.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div>
      <PageHeader
        title="Users"
        subtitle="People who can sign in to plan and run events."
        actions={
          <button className="btn-primary" onClick={() => setDrawer("new")} data-testid="add-user">
            <UserPlus />
            Add User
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
        {notice && (
          <div className="alert alert-ok" role="status">
            <KeyRound />
            <span>{notice}</span>
          </div>
        )}
        <div className="card card-flush" style={{ overflowX: "auto" }}>
          <table data-testid="users-table">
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
              {users.map((u) => {
                const self = u.id === me?.id;
                return (
                  <tr key={u.id} data-testid="user-row">
                    <td>
                      <div className="row-nowrap" style={{ gap: 10 }}>
                        <Avatar name={u.name} photoUrl={u.photoUrl} />
                        <div>
                          <div className="cell-strong">
                            {u.name}
                            {self && <span className="muted"> (you)</span>}
                          </div>
                          <div className="muted xsmall">{u.email}</div>
                        </div>
                      </div>
                    </td>
                    <td>{USER_ROLE_LABELS[u.role] ?? u.role}</td>
                    <td className="muted">{fmtDate(u.createdAt)}</td>
                    <td>{u.isActive ? <span className="badge badge-ok">Active</span> : <span className="badge s-archived">Deactivated</span>}</td>
                    <td style={{ textAlign: "right" }}>
                      <Menu
                        label={`Options for ${u.name}`}
                        items={[
                          { label: "Edit Details", icon: <Pencil />, onSelect: () => setDrawer(u) },
                          { label: "Update Password", icon: <KeyRound />, onSelect: () => setPasswordFor(u) },
                          !self &&
                            (u.isActive
                              ? { label: "Deactivate", icon: <UserX />, onSelect: () => void setActive(u, false) }
                              : { label: "Reactivate", icon: <UserCheck />, onSelect: () => void setActive(u, true) }),
                          !self && { label: "Delete User", icon: <Trash2 />, danger: true, separated: true, onSelect: () => void remove(u) },
                        ]}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <Drawer open={drawer !== null} onClose={() => setDrawer(null)} title={drawer === "new" ? "Add User" : "Edit User"} testId="user-drawer">
        {drawer !== null && (
          <UserForm
            user={drawer === "new" ? null : drawer}
            self={drawer !== "new" && drawer.id === me?.id}
            onCancel={() => setDrawer(null)}
            onSaved={() => {
              setDrawer(null);
              load();
            }}
          />
        )}
      </Drawer>
      <Drawer open={passwordFor !== null} onClose={() => setPasswordFor(null)} title="Update Password" testId="password-drawer">
        {passwordFor && (
          <PasswordForm
            user={passwordFor}
            self={passwordFor.id === me?.id}
            onCancel={() => setPasswordFor(null)}
            onSaved={() => {
              setNotice(passwordFor.id === me?.id ? "Your password was updated." : `${passwordFor.name}'s password was updated. They were signed out and sign in with the new password.`);
              setPasswordFor(null);
              setTimeout(() => setNotice(null), 6000);
            }}
          />
        )}
      </Drawer>
    </div>
  );
}

/** Sets a user's password (administrators). They are signed out everywhere and sign in with the new one. */
function PasswordForm({ user, self, onCancel, onSaved }: { user: UserRow; self: boolean; onCancel: () => void; onSaved: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && confirm !== password;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setError("The passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      await api(`/api/users/${user.id}/password`, { method: "PUT", body: { password } });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="drawer-panel" onSubmit={submit} data-testid="password-form">
      <div className="drawer-body">
        <div className="row-nowrap" style={{ gap: 12 }}>
          <Avatar name={user.name} photoUrl={user.photoUrl} size={44} />
          <div style={{ minWidth: 0 }}>
            <div className="cell-strong truncate">{user.name}</div>
            <div className="muted small truncate">{user.email}</div>
          </div>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {self
            ? "Sets a new password for your account. You stay signed in here."
            : "They are signed out on every device and sign in with the new password. Share it with them privately."}
        </p>
        {error && (
          <div className="error">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}
        <fieldset disabled={busy} className="stack">
          <label>
            New password
            <div className="input-with-button">
              <input type={show ? "text" : "password"} aria-label="New password" required minLength={10} maxLength={200} autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" className="btn-ghost btn-icon btn-sm" aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} onClick={() => setShow((v) => !v)}>
                {show ? <EyeOff /> : <Eye />}
              </button>
            </div>
            <span className="hint">At least 10 characters.</span>
          </label>
          <label>
            Confirm new password
            <input type={show ? "text" : "password"} aria-label="Confirm new password" required minLength={10} maxLength={200} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch} />
            {mismatch && <span className="hint" style={{ color: "var(--danger-text)" }}>The passwords don&apos;t match.</span>}
          </label>
        </fieldset>
      </div>
      <div className="drawer-foot">
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn-primary" disabled={busy || mismatch}>
          {busy ? "Updating…" : "Update Password"}
        </button>
      </div>
    </form>
  );
}

/** Resizes a picked image to a 256px square (cropped to fill) JPEG, in the browser. */
async function toSquarePhoto(file: File, size = 256): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't read this image"))), "image/jpeg", 0.88));
}

/** The drawer's form: a new user (with an initial password), or an existing user's details. */
function UserForm({ user, self, onCancel, onSaved }: { user: UserRow | null; self: boolean; onCancel: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: user?.name ?? "", email: user?.email ?? "", password: "", role: (user?.role ?? "coordinator") as UserRole });
  // undefined: unchanged; null: remove; Blob: the new photo.
  const [photo, setPhoto] = useState<Blob | null | undefined>(undefined);
  const [preview, setPreview] = useState<string | null>(user?.photoUrl ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => () => void (preview?.startsWith("blob:") && URL.revokeObjectURL(preview)), [preview]);

  async function pick(file: File | undefined) {
    if (!file) return;
    try {
      const blob = await toSquarePhoto(file);
      setPhoto(blob);
      setPreview(URL.createObjectURL(blob));
    } catch {
      setError("Couldn't read this image. Use a JPEG, PNG or WebP photo.");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let id = user?.id;
      if (!user) {
        id = (await api<{ user: UserRow }>("/api/users", { body: form })).user.id;
      } else {
        const changes: Record<string, string> = {};
        if (form.name !== user.name) changes.name = form.name;
        if (form.role !== user.role) changes.role = form.role;
        if (Object.keys(changes).length) await api(`/api/users/${user.id}`, { method: "PATCH", body: changes });
      }
      if (photo) await api(`/api/users/${id}/photo`, { method: "PUT", body: photo });
      else if (photo === null && user?.photoUrl) await api(`/api/users/${id}/photo`, { method: "DELETE" });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const set = (k: "name" | "email" | "password") => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  // Viewers join events by QR code; administrators only turn existing viewers into staff (or back).
  const roles = USER_ROLES.filter((r) => r !== "viewer" || user?.role === "viewer");

  return (
    <form className="drawer-panel" onSubmit={submit} data-testid="user-form">
      <div className="drawer-body">
        {error && (
          <div className="error">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}
        <fieldset disabled={busy} className="stack">
          <div className="photo-field">
            <Avatar name={form.name || "?"} photoUrl={preview} size={72} />
            <div className="stack-sm">
              <span className="small strong">Photo</span>
              <div className="row">
                <button type="button" className="btn-sm" onClick={() => fileInput.current?.click()}>
                  <ImageUp />
                  {preview ? "Change Photo" : "Upload Photo"}
                </button>
                {preview && (
                  <button
                    type="button"
                    className="btn-sm btn-ghost"
                    onClick={() => {
                      setPhoto(null);
                      setPreview(null);
                    }}
                  >
                    Remove
                  </button>
                )}
              </div>
              <span className="hint">JPEG, PNG or WebP. Cropped to a square.</span>
              <input
                ref={fileInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                aria-label="Photo"
                onChange={(e) => {
                  void pick(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </div>
          </div>
          <label>
            Name
            <input required maxLength={120} value={form.name} onChange={set("name")} autoFocus={!user} />
          </label>
          <label>
            Email
            {user ? (
              <>
                <input type="email" value={form.email} readOnly disabled aria-readonly="true" />
                <span className="hint">The email is how they sign in, so it can&apos;t be changed.</span>
              </>
            ) : (
              <input type="email" required maxLength={254} value={form.email} onChange={set("email")} />
            )}
          </label>
          {!user && (
            <label>
              Initial password
              <input type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={set("password")} />
              <span className="hint">At least 10 characters. Share it privately; an administrator can update it later from this page.</span>
            </label>
          )}
          <label>
            Role
            <select value={form.role} disabled={self} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as UserRole }))}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {USER_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
            <span className="hint">{self ? "You can't change your own role." : ROLE_HINTS[form.role]}</span>
          </label>
        </fieldset>
      </div>
      <div className="drawer-foot">
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : user ? "Save Changes" : "Create User"}
        </button>
      </div>
    </form>
  );
}
