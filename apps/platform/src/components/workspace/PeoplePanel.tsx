"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Mail, Pencil, Phone, Plus, Trash2, UsersRound } from "lucide-react";
import { CONTACT_ROLE_SUGGESTIONS } from "@resonance/shared";
import { TopbarActions } from "@/components/AppShell";
import { confirmDialog, Menu } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import type { ContactRow } from "@/lib/types";

/** People at the event: contacts with their roles (tap to call or email). Viewers are on the Devices page. */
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
      {canEdit && (
        <TopbarActions>
          <button className="btn-primary" onClick={() => setEditing("new")} disabled={editing !== null}>
            <Plus />
            Add Contact
          </button>
        </TopbarActions>
      )}
      {editing === "new" && <ContactForm eventId={eventId} onDone={async () => (setEditing(null), await onChanged())} onCancel={() => setEditing(null)} onError={onError} />}
      {contacts.length === 0 && editing !== "new" ? (
        <div className="card empty">
          <UsersRound />
          <strong>No contacts yet</strong>
          <span>{canEdit ? "Add the people running the event — stage manager, AV technician, client, venue — with their phone numbers." : "The coordinator hasn't added contacts yet."}</span>
        </div>
      ) : (
        contacts.length > 0 && (
          <div className="contact-list" data-testid="contacts">
            {contacts.map((c, i) =>
              editing !== "new" && editing?.id === c.id ? (
                <div key={c.id} className="contact-row is-editing">
                  <ContactForm eventId={eventId} contact={c} onDone={async () => (setEditing(null), await onChanged())} onCancel={() => setEditing(null)} onError={onError} />
                </div>
              ) : (
                <article key={c.id} className="contact-row">
                  <span className="avatar">{c.name.slice(0, 1).toUpperCase()}</span>
                  <div className="contact-who">
                    <div className="row-nowrap" style={{ gap: 8, minWidth: 0 }}>
                      <strong className="truncate">{c.name}</strong>
                      {c.role && <span className="badge no-dot">{c.role}</span>}
                    </div>
                    {(c.organization || c.notes) && <div className="muted small contact-meta">{[c.organization, c.notes].filter(Boolean).join(" · ")}</div>}
                  </div>
                  <div className="contact-actions">
                    {c.phone && (
                      <a className="btn btn-sm" href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}>
                        <Phone />
                        {c.phone}
                      </a>
                    )}
                    {c.email && (
                      <a className="btn btn-sm" href={`mailto:${c.email}`} title={c.email}>
                        <Mail />
                        <span className="truncate">{c.email}</span>
                      </a>
                    )}
                    {!c.phone && !c.email && <span className="muted small">No phone or email</span>}
                  </div>
                  {canEdit && (
                    <Menu
                      label={`Options for ${c.name}`}
                      items={[
                        { label: "Edit Contact", icon: <Pencil />, onSelect: () => setEditing(c) },
                        i > 0 && { label: "Move Up", icon: <ArrowUp />, onSelect: () => void move(i, -1) },
                        i < contacts.length - 1 && { label: "Move Down", icon: <ArrowDown />, onSelect: () => void move(i, 1) },
                        { label: "Remove Contact", icon: <Trash2 />, danger: true, separated: true, onSelect: () => void remove(c) },
                      ]}
                    />
                  )}
                </article>
              ),
            )}
          </div>
        )
      )}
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
      <div className="editor-actions">
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn-primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : contact ? "Save" : "Add Contact"}
        </button>
      </div>
    </form>
  );
}
