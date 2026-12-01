"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Copy, ListChecks, Pencil, Plus, Trash2 } from "lucide-react";
import { CHECKLIST_SECTION_LABELS, CHECKLIST_SECTIONS } from "@resonance/shared";
import { PageHeader, useMe } from "@/components/AppShell";
import { confirmDialog, Menu, promptDialog } from "@/components/ui";
import { TemplateArt } from "@/components/checklist";
import { api, errorMessage } from "@/lib/api";
import type { ChecklistTemplateRow } from "@/lib/types";

/** Checklists by type of event: coordinators start an event's checklist from one ("Add Starter Checklist"). */
export default function ChecklistsPage() {
  const me = useMe();
  const router = useRouter();
  const [templates, setTemplates] = useState<ChecklistTemplateRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ templates: ChecklistTemplateRow[] }>("/api/checklist-templates")
      .then((r) => setTemplates(r.templates))
      .catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  async function create() {
    const name = await promptDialog({ title: "New Checklist", message: "Name it after the type of event it's for.", confirmLabel: "Create", input: { label: "Name", placeholder: "e.g. Graduation ceremony" } });
    if (!name) return;
    try {
      const { template } = await api<{ template: ChecklistTemplateRow }>("/api/checklist-templates", { body: { name, description: "", items: [] } });
      router.push(`/checklists/${template.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function duplicate(t: ChecklistTemplateRow) {
    try {
      const { template } = await api<{ template: ChecklistTemplateRow }>("/api/checklist-templates", {
        body: { name: `${t.name} (copy)`.slice(0, 80), description: t.description, items: t.items, art: t.art },
      });
      router.push(`/checklists/${template.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function remove(t: ChecklistTemplateRow) {
    if (!(await confirmDialog({ title: `Delete “${t.name}”?`, message: "Events that already use it keep their checklist.", confirmLabel: "Delete", danger: true }))) return;
    try {
      await api(`/api/checklist-templates/${t.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (me?.role === "viewer") return <div className="error">Not available for viewers.</div>;

  return (
    <div className="stack-lg">
      <PageHeader
        title="Checklists"
        subtitle="Starter checklists by type of event. Events copy one with Add Starter Checklist; edits here don't change events that already have a checklist."
        actions={
          <button className="btn-primary" onClick={() => void create()} data-testid="new-checklist">
            <Plus />
            New Checklist
          </button>
        }
      />
      {error && (
        <div className="error">
          <AlertCircle />
          <span>{error}</span>
        </div>
      )}
      {templates === null ? (
        <div className="skeleton" style={{ height: 200 }} />
      ) : templates.length === 0 ? (
        <div className="card empty">
          <ListChecks />
          <strong>No checklists yet</strong>
          <span>Create one for each type of event you run.</span>
        </div>
      ) : (
        <div className="template-grid" data-testid="checklist-templates">
          {templates.map((t) => (
            <article
              key={t.id}
              className="card template-card"
              data-testid="template-card"
              onMouseMove={(e) => {
                // Parallax: the picture's layers drift with the pointer (-1…1 from the card's centre).
                const r = e.currentTarget.getBoundingClientRect();
                e.currentTarget.style.setProperty("--px", (((e.clientX - r.left) / r.width) * 2 - 1).toFixed(3));
                e.currentTarget.style.setProperty("--py", (((e.clientY - r.top) / r.height) * 2 - 1).toFixed(3));
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.setProperty("--px", "0");
                e.currentTarget.style.setProperty("--py", "0");
              }}
            >
              <TemplateArt name={t.name} art={t.art} imageUrl={t.imageUrl} />
              <div className="template-body">
                <div className="row-nowrap" style={{ alignItems: "flex-start" }}>
                  {/* The link covers the whole card (::after); the options menu sits above it. */}
                  <Link href={`/checklists/${t.id}`} className="grow template-link">
                    <strong>{t.name}</strong>
                    {t.description && <span className="muted small">{t.description}</span>}
                  </Link>
                  <Menu
                    label={`Options for ${t.name}`}
                    items={[
                      { label: "Edit", icon: <Pencil />, href: `/checklists/${t.id}` },
                      { label: "Duplicate", icon: <Copy />, onSelect: () => void duplicate(t) },
                      { label: "Delete Checklist", icon: <Trash2 />, danger: true, separated: true, onSelect: () => void remove(t) },
                    ]}
                  />
                </div>
                <div className="row template-counts">
                  {CHECKLIST_SECTIONS.map((s) => (
                    <span key={s} className="badge no-dot">
                      {t.items.filter((i) => i.section === s).length} {CHECKLIST_SECTION_LABELS[s].replace(/ the event/i, "").toLowerCase()}
                    </span>
                  ))}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
