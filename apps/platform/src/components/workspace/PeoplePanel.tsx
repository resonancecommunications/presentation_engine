"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Mail, Pencil, Phone, Plus, QrCode, RefreshCw, Trash2, UserMinus, UsersRound, X } from "lucide-react";
import { CONTACT_ROLE_SUGGESTIONS } from "@resonance/shared";
import { useMe } from "@/components/AppShell";
import { confirmDialog } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import type { ContactRow, ViewerRow } from "@/lib/types";

/**
 * People at the event: contacts with their roles (tap to call or email), and —
 * for administrators — the viewers who joined by QR code.
 */
export function PeoplePanel({
  eventId,
  contacts,
  canEdit,
  onChanged,
  onError,
}: {
  eventId: string;
  contacts: ContactRow[];
  canEdit: boolean;
  onChanged: () => Promise<void> | void;
  onError: (m: string) => void;
}) {
  const me = useMe();
  const [editing, setEditing] = useState<ContactRow | "new" | null>(null);

  async function move(i: number, dir: -1 | 1) {
    const ids = contacts.map((c) => c.id);
    const j = i + dir;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    try {
      await api(`/api/events/${eventId}/contacts/order`, { method: "PUT", body: { contactIds: ids } });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function remove(c: ContactRow) {
    if (!(await confirmDialog({ title: `Remove ${c.name}?`, message: "They are removed from this event's contacts.", confirmLabel: "Remove", danger: true }))) return;
    try {
      await api(`/api/events/${eventId}/contacts/${c.id}`, { method: "DELETE" });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <div className="stack-lg">
      <section className="stack">
        <div className="row">
          <h3 className="grow">Contacts</h3>
          {canEdit && editing === null && (
            <button className="btn-primary" onClick={() => setEditing("new")}>
              <Plus />
              Add contact
            </button>
          )}
        </div>
        {editing === "new" && <ContactForm eventId={eventId} onDone={async () => (setEditing(null), await onChanged())} onCancel={() => setEditing(null)} onError={onError} />}
        {contacts.length === 0 && editing !== "new" ? (
          <div className="card empty">
            <UsersRound />
            <strong>No contacts yet</strong>
            <span>{canEdit ? "Add the people running the event — stage manager, AV technician, client, venue — with their phone numbers." : "The coordinator hasn't added contacts yet."}</span>
          </div>
        ) : (
          <div className="contact-grid" data-testid="contacts">
            {contacts.map((c, i) =>
              editing !== "new" && editing?.id === c.id ? (
                <ContactForm key={c.id} eventId={eventId} contact={c} onDone={async () => (setEditing(null), await onChanged())} onCancel={() => setEditing(null)} onError={onError} />
              ) : (
                <article key={c.id} className="card contact">
                  <div className="row-nowrap">
                    <span className="avatar">{c.name.slice(0, 1).toUpperCase()}</span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <strong className="truncate" style={{ display: "block" }}>
                        {c.name}
                      </strong>
                      <div className="muted small">{[c.role, c.organization].filter(Boolean).join(" · ") || "—"}</div>
                    </div>
                  </div>
                  {(c.phone || c.email) && (
                    <div className="row contact-actions">
                      {c.phone && (
                        <a className="btn btn-sm" href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}>
                          <Phone />
                          {c.phone}
                        </a>
                      )}
                      {c.email && (
                        <a className="btn btn-sm" href={`mailto:${c.email}`}>
                          <Mail />
                          {c.email}
                        </a>
                      )}
                    </div>
                  )}
                  {c.notes && <p className="small text-2" style={{ margin: 0 }}>{c.notes}</p>}
                  {canEdit && (
                    <div className="row-nowrap contact-edit">
                      <button className="btn-sm btn-ghost btn-icon" aria-label="Move up" disabled={i === 0} onClick={() => void move(i, -1)}>
                        <ArrowUp />
                      </button>
                      <button className="btn-sm btn-ghost btn-icon" aria-label="Move down" disabled={i === contacts.length - 1} onClick={() => void move(i, 1)}>
                        <ArrowDown />
                      </button>
                      <span className="grow" />
                      <button className="btn-sm btn-ghost" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}>
                        <Pencil />
                        Edit
                      </button>
                      <button className="btn-sm btn-ghost btn-icon" aria-label={`Remove ${c.name}`} onClick={() => void remove(c)}>
                        <Trash2 />
                      </button>
                    </div>
                  )}
                </article>
              ),
            )}
          </div>
        )}
      </section>

      {me?.role === "admin" && <ViewersSection eventId={eventId} onError={onError} />}
    </div>
  );
}

function ContactForm({ eventId, contact, onDone, onCancel, onError }: { eventId: string; contact?: ContactRow; onDone: () => Promise<void>; onCancel: () => void; onError: (m: string) => void }) {
  const [f, setF] = useState({
    name: contact?.name ?? "",
    role: contact?.role ?? "",
    organization: contact?.organization ?? "",
    phone: contact?.phone ?? "",
    email: contact?.email ?? "",
    notes: contact?.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (contact) await api(`/api/events/${eventId}/contacts/${contact.id}`, { method: "PATCH", body: f });
      else await api(`/api/events/${eventId}/contacts`, { method: "POST", body: f });
      await onDone();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack contact-form" onSubmit={save} data-testid="contact-form">
      <div className="grid-2">
        <label>
          Name
          <input required maxLength={120} value={f.name} onChange={set("name")} autoFocus />
        </label>
        <label>
          Role at the event
          <input list="contact-roles" maxLength={80} value={f.role} onChange={set("role")} placeholder="e.g. Stage manager" />
        </label>
        <label>
          Phone
          <input type="tel" maxLength={40} value={f.phone} onChange={set("phone")} />
        </label>
        <label>
          Email
          <input type="email" maxLength={200} value={f.email} onChange={set("email")} />
        </label>
        <label>
          Organization
          <input maxLength={120} value={f.organization} onChange={set("organization")} placeholder="e.g. Venue, client, supplier" />
        </label>
        <label>
          Notes
          <input maxLength={500} value={f.notes} onChange={set("notes")} placeholder="e.g. On site from 7:00, backstage" />
        </label>
      </div>
      <datalist id="contact-roles">
        {CONTACT_ROLE_SUGGESTIONS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      <div className="row">
        <button className="btn-primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : contact ? "Save" : "Add contact"}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface InviteStatus {
  open: boolean;
  token?: string | null;
  openedAt: string | null;
}

/** Administrators: the QR code viewers scan to join, and the viewers who joined. */
function ViewersSection({ eventId, onError }: { eventId: string; onError: (m: string) => void }) {
  const [invite, setInvite] = useState<InviteStatus | null>(null);
  const [viewers, setViewers] = useState<ViewerRow[] | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [i, v] = await Promise.all([api<{ invite: InviteStatus }>(`/api/events/${eventId}/viewers/invite`), api<{ viewers: ViewerRow[] }>(`/api/events/${eventId}/viewers`)]);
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
    if (renew && !(await confirmDialog({ title: "Make a new QR code?", message: "The current QR code and link stop working. Viewers who already joined keep their access.", confirmLabel: "New code" }))) return;
    setBusy(true);
    try {
      setInvite((await api<{ invite: InviteStatus }>(`/api/events/${eventId}/viewers/invite`, { method, ...(renew ? { body: { renew: true } } : {}) })).invite);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeViewer(v: ViewerRow) {
    if (!(await confirmDialog({ title: `Remove ${v.name}?`, message: "They lose access to this event (their account stays).", confirmLabel: "Remove", danger: true }))) return;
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
          <>
            <button className="btn-sm" disabled={busy} onClick={() => void act("POST", true)}>
              <RefreshCw />
              New code
            </button>
            <button className="btn-sm btn-ghost" disabled={busy} onClick={() => void act("DELETE")}>
              <X />
              Close invite
            </button>
          </>
        ) : (
          <button className="btn-primary" disabled={busy || !invite} onClick={() => void act("POST")}>
            <QrCode />
            Invite viewers
          </button>
        )}
      </div>
      <p className="muted small">Viewers see this event's program, people and updates, and can post updates. They can't change anything or control the screens.</p>
      {invite?.open && link && (
        <div className="card invite-card">
          {/* Generated here from the link, by the qrcode library. */}
          <div className="share-qr" role="img" aria-label="QR code to join as a viewer" dangerouslySetInnerHTML={qr ? { __html: qr } : undefined} data-testid="viewer-qr" />
          <div className="stack-sm" style={{ minWidth: 0 }}>
            <strong>Scan to join as a viewer</strong>
            <span className="muted small">Show this code on screen or print it. People scan it with their phone camera, create a viewer account (or sign in) and land on this event.</span>
            <code className="invite-link" data-testid="viewer-link">
              {link}
            </code>
            <button className="btn-sm" onClick={() => void navigator.clipboard?.writeText(link)}>
              Copy link
            </button>
          </div>
        </div>
      )}
      {viewers && viewers.length > 0 && (
        <div className="card card-flush" style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Joined</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {viewers.map((v) => (
                <tr key={v.id}>
                  <td>
                    {v.name}
                    {!v.isActive && <span className="badge s-archived" style={{ marginLeft: 6 }}>Deactivated</span>}
                  </td>
                  <td className="muted">{v.email}</td>
                  <td className="muted">{fmtDate(v.joinedAt)}</td>
                  <td>
                    <button className="btn-sm btn-ghost" onClick={() => void removeViewer(v)}>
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
