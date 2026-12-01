"use client";

import Link from "next/link";
import { TopbarActions } from "@/components/AppShell";
import { useEffect, useState } from "react";
import { AlertCircle, ListChecks, Plus, X } from "lucide-react";
import { confirmDialog } from "@/components/ui";
import { InlineEdit, ModalDialog } from "@/components/checklist";
import { CHECKLIST_SECTION_LABELS, CHECKLIST_SECTIONS, type ChecklistSection } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { syncEngine } from "@/lib/offline/sync";
import { fmtTime } from "@/lib/format";
import type { ChecklistRow, ChecklistTemplateRow } from "@/lib/types";

/**
 * The event's checklist. Empty: "Add Starter Checklist" picks one of the
 * checklists by type of event (Checklists page). Then "Add Item" adds one;
 * clicking an item's text edits it. Progress is the ring in the title bar.
 */
export function ChecklistPanel({
  eventId,
  items,
  readOnly,
  offline,
  onError,
}: {
  eventId: string;
  items: ChecklistRow[];
  readOnly: boolean;
  offline: boolean;
  onError: (m: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState(false);
  // Ticks are offline-capable operations (outbox → projection → sync). The local
  // override makes the box respond instantly until the projection catches up.
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  const isDone = (i: ChecklistRow) => optimistic[i.id] ?? i.done;
  useEffect(() => {
    setOptimistic((o) => {
      const next = { ...o };
      for (const i of items) if (next[i.id] === i.done) delete next[i.id];
      return Object.keys(next).length === Object.keys(o).length ? o : next;
    });
  }, [items]);

  async function toggle(i: ChecklistRow, done: boolean) {
    setOptimistic((o) => ({ ...o, [i.id]: done }));
    try {
      await syncEngine.submit({ kind: "checklist.done", eventId, checklistItemId: i.id, done });
    } catch (err) {
      setOptimistic(({ [i.id]: _drop, ...rest }) => rest);
      onError(errorMessage(err));
    }
  }

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
      syncEngine.bump();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const canEdit = !readOnly && !offline;

  return (
    <div className="stack-lg" style={{ maxWidth: 840 }}>
      {canEdit && (
        <TopbarActions>
          {items.length === 0 ? (
            <button className="btn-primary" disabled={busy !== null} onClick={() => setPicking(true)}>
              <ListChecks />
              Add Starter Checklist
            </button>
          ) : (
            <button className="btn-primary" disabled={busy !== null} onClick={() => setAdding(true)} data-testid="add-checklist-item">
              <Plus />
              Add Item
            </button>
          )}
        </TopbarActions>
      )}

      {items.length === 0 && (
        <div className="card empty">
          <ListChecks />
          <strong>No checklist yet</strong>
          <span>
            {canEdit ? "Start from a checklist for this type of event, then edit it to fit. Or add your own items one by one." : "The coordinator hasn't added a checklist yet."}
          </span>
          {canEdit && (
            <button className="btn-sm btn-ghost" onClick={() => setAdding(true)}>
              <Plus />
              Add Your Own Item
            </button>
          )}
        </div>
      )}

      {CHECKLIST_SECTIONS.map((sec) => {
        const rows = items.filter((i) => i.section === sec);
        if (!rows.length) return null;
        return (
          <div key={sec} className="card check-section">
            <h3>
              <ListChecks className="card-title-icon" />
              {CHECKLIST_SECTION_LABELS[sec]}
              <span className="tab-count">
                {rows.filter(isDone).length}/{rows.length}
              </span>
            </h3>
            {rows.map((i) => (
              <div key={i.id} className={`check-row ${isDone(i) ? "done" : ""}`}>
                <input
                  type="checkbox"
                  checked={isDone(i)}
                  disabled={readOnly || busy === i.id}
                  onChange={(e) => void toggle(i, e.target.checked)}
                  aria-label={i.title}
                />
                <div className="grow" style={{ minWidth: 0 }}>
                  <InlineEdit
                    className="title"
                    value={i.title}
                    label={`Edit “${i.title}”`}
                    disabled={!canEdit || busy === i.id}
                    onSave={(title) => run(i.id, () => api(`/api/events/${eventId}/checklist/${i.id}`, { method: "PATCH", body: { title } }))}
                  />
                  {i.done && (
                    <div className="muted small">
                      {i.doneByName ?? "Someone"} · {i.doneAt ? fmtTime(i.doneAt) : ""}
                    </div>
                  )}
                </div>
                {canEdit && (
                  <button
                    className="btn-sm btn-ghost btn-icon remove"
                    aria-label={`Remove ${i.title}`}
                    onClick={async () => {
                      if (await confirmDialog({ title: `Remove “${i.title}”?`, confirmLabel: "Remove", danger: true }))
                        void run(i.id, () => api(`/api/events/${eventId}/checklist/${i.id}`, { method: "DELETE" }));
                    }}
                  >
                    <X />
                  </button>
                )}
              </div>
            ))}
          </div>
        );
      })}

      {canEdit && (
        <>
          <ModalDialog open={picking} onClose={() => setPicking(false)} className="template-picker" testId="template-picker">
            <TemplatePicker
              onCancel={() => setPicking(false)}
              onPick={(templateId) =>
                run("defaults", async () => {
                  await api(`/api/events/${eventId}/checklist/defaults`, { body: { templateId } });
                  setPicking(false);
                })
              }
            />
          </ModalDialog>
          <ModalDialog open={adding} onClose={() => setAdding(false)} className="add-item-dialog" testId="add-checklist-item-dialog">
            <AddChecklistItem
              onCancel={() => setAdding(false)}
              onAdd={(title, section) =>
                run("add", async () => {
                  await api(`/api/events/${eventId}/checklist`, { body: { title, section } });
                  setAdding(false);
                })
              }
            />
          </ModalDialog>
        </>
      )}
    </div>
  );
}

/** Choose a checklist by type of event. */
function TemplatePicker({ onPick, onCancel }: { onPick: (templateId: string) => Promise<void>; onCancel: () => void }) {
  const [templates, setTemplates] = useState<ChecklistTemplateRow[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ templates: ChecklistTemplateRow[] }>("/api/checklist-templates")
      .then((r) => {
        setTemplates(r.templates);
        setChosen((c) => c ?? r.templates[0]?.id ?? null);
      })
      .catch((err) => setError(errorMessage(err)));
  }, []);

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!chosen) return;
        setBusy(true);
        await onPick(chosen);
        setBusy(false);
      }}
    >
      <div className="dialog-body stack">
        <div className="stack-sm">
          <h3>Add a Starter Checklist</h3>
          <p className="muted small" style={{ margin: 0 }}>
            Pick the type of event. You can edit, add and remove items afterwards.
          </p>
        </div>
        {error && (
          <div className="error">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}
        {templates === null && !error && <div className="skeleton" style={{ height: 160 }} />}
        {templates?.length === 0 && (
          <p className="muted">
            No checklists yet. Create one on the <Link href="/checklists">Checklists</Link> page.
          </p>
        )}
        {templates && templates.length > 0 && (
          <div className="template-options" role="radiogroup" aria-label="Type of event">
            {templates.map((t) => (
              <label key={t.id} className={`template-option ${chosen === t.id ? "selected" : ""}`}>
                <input type="radio" name="template" value={t.id} checked={chosen === t.id} onChange={() => setChosen(t.id)} />
                <span className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                  <strong>{t.name}</strong>
                  {t.description && <span className="muted small">{t.description}</span>}
                </span>
                <span className="tab-count">{t.items.length}</span>
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="dialog-actions">
        <Link href="/checklists" className="btn btn-ghost" style={{ marginRight: "auto" }}>
          Manage Checklists
        </Link>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn-primary" disabled={!chosen || busy}>
          {busy ? "Adding…" : "Add Checklist"}
        </button>
      </div>
    </form>
  );
}

function AddChecklistItem({ onAdd, onCancel }: { onAdd: (title: string, section: ChecklistSection) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [section, setSection] = useState<ChecklistSection>("before");
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!title.trim()) return;
        setBusy(true);
        await onAdd(title, section);
        setBusy(false);
      }}
    >
      <div className="dialog-body stack">
        <h3>Add Checklist Item</h3>
        <fieldset disabled={busy} className="stack">
          <label>
            Item
            <input autoFocus required value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Confirm lapel mics charged" />
          </label>
          <label>
            Section
            <select value={section} onChange={(e) => setSection(e.target.value as ChecklistSection)}>
              {CHECKLIST_SECTIONS.map((s) => (
                <option key={s} value={s}>
                  {CHECKLIST_SECTION_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn-primary" disabled={busy}>
          <Plus />
          {busy ? "Adding…" : "Add Item"}
        </button>
      </div>
    </form>
  );
}
