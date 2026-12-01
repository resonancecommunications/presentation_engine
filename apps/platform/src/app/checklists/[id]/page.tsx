"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useRef, useState } from "react";
import { AlertCircle, ChevronLeft, Image as ImageIcon, ListChecks, Plus, Save, Sparkles, Trash2, Upload, X } from "lucide-react";
import { CHECKLIST_ART, CHECKLIST_SECTION_LABELS, CHECKLIST_SECTIONS, type ChecklistArt, type ChecklistSection, type ChecklistTemplateItem } from "@resonance/shared";
import { TopbarActions, useSetTopbar } from "@/components/AppShell";
import { ART, artFor, InlineEdit, ModalDialog, TemplateArt } from "@/components/checklist";
import { confirmDialog, Menu } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import type { ChecklistTemplateRow } from "@/lib/types";

type Draft = { name: string; description: string; items: (ChecklistTemplateItem & { key: number })[] };
let nextKey = 1;
const toDraft = (t: ChecklistTemplateRow): Draft => ({ name: t.name, description: t.description, items: t.items.map((i) => ({ ...i, key: nextKey++ })) });
const payload = (d: Draft) => ({ name: d.name, description: d.description, items: d.items.map(({ section, title }) => ({ section, title })) });

/** Edit one checklist template: its name, description and items per section (click an item to edit it). */
export default function ChecklistTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [saved, setSaved] = useState<ChecklistTemplateRow | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    api<{ template: ChecklistTemplateRow }>(`/api/checklist-templates/${id}`)
      .then((r) => {
        setSaved(r.template);
        setDraft(toDraft(r.template));
      })
      .catch((e) => setError(errorMessage(e)));
  }, [id]);

  const dirty = !!saved && !!draft && JSON.stringify(payload(draft)) !== JSON.stringify(payload(toDraft(saved)));

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const setTopbar = useSetTopbar();
  const title = saved?.name ?? "Checklist";
  const description = saved?.description || "Starter checklist for this type of event.";
  useEffect(() => {
    setTopbar(
      <div className="view-head-lead">
        <Link href="/checklists" className="btn btn-icon back-button" aria-label="Back to Checklists" title="Back to Checklists">
          <ChevronLeft />
        </Link>
        <div className="view-head" data-testid="view-title">
          <h1>{title}</h1>
          <span className="view-sub">{description}</span>
        </div>
      </div>,
    );
    return () => setTopbar(null);
  }, [setTopbar, title, description]);

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const { template } = await api<{ template: ChecklistTemplateRow }>(`/api/checklist-templates/${id}`, { method: "PUT", body: payload(draft) });
      setSaved(template);
      setDraft(toDraft(template));
      setNotice("Saved");
      setTimeout(() => setNotice(null), 2500);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!saved || !(await confirmDialog({ title: `Delete “${saved.name}”?`, message: "Events that already use it keep their checklist.", confirmLabel: "Delete", danger: true }))) return;
    try {
      await api(`/api/checklist-templates/${id}`, { method: "DELETE" });
      router.push("/checklists");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const update = (fn: (d: Draft) => Draft) => setDraft((d) => (d ? fn(d) : d));
  const setItem = (key: number, title: string) => update((d) => ({ ...d, items: d.items.map((i) => (i.key === key ? { ...i, title } : i)) }));
  const removeItem = (key: number) => update((d) => ({ ...d, items: d.items.filter((i) => i.key !== key) }));
  const addItem = (section: ChecklistSection, title: string) => update((d) => ({ ...d, items: [...d.items, { section, title, key: nextKey++ }] }));

  if (!draft) {
    return error ? (
      <div className="error">
        <AlertCircle />
        <span>{error}</span>
      </div>
    ) : (
      <div className="skeleton" style={{ height: 240 }} />
    );
  }

  return (
    <div className="stack-lg" style={{ maxWidth: 840 }} data-testid="checklist-template-editor">
      <TopbarActions>
        {notice && <span className="muted small">{notice}</span>}
        <button className="btn-primary" disabled={!dirty || busy || !draft.name.trim()} onClick={() => void save()} data-testid="save-checklist">
          <Save />
          {busy ? "Saving…" : "Save Changes"}
        </button>
        <Menu label="Checklist options" items={[{ label: "Delete Checklist", icon: <Trash2 />, danger: true, onSelect: () => void remove() }]} />
      </TopbarActions>
      {error && (
        <div className="error">
          <AlertCircle />
          <span>{error}</span>
        </div>
      )}
      <div className="card template-intro" data-testid="template-intro">
        <div
          className="template-intro-art"
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            e.currentTarget.style.setProperty("--px", (((e.clientX - r.left) / r.width) * 2 - 1).toFixed(3));
            e.currentTarget.style.setProperty("--py", (((e.clientY - r.top) / r.height) * 2 - 1).toFixed(3));
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.setProperty("--px", "0");
            e.currentTarget.style.setProperty("--py", "0");
          }}
        >
          <TemplateArt name={draft.name || saved!.name} art={saved!.art} imageUrl={saved!.imageUrl} />
          <button type="button" className="btn-sm change-image" onClick={() => setPicking(true)} data-testid="change-image">
            <ImageIcon />
            Change Image
          </button>
        </div>
        <div className="stack">
          <label>
            Type of event
            <input required maxLength={80} value={draft.name} onChange={(e) => update((d) => ({ ...d, name: e.target.value }))} />
          </label>
          <label>
            Description
            <textarea rows={3} maxLength={300} value={draft.description} onChange={(e) => update((d) => ({ ...d, description: e.target.value }))} placeholder="What kind of event it suits" />
          </label>
        </div>
      </div>
      <ModalDialog open={picking} onClose={() => setPicking(false)} className="image-picker" testId="image-picker">
        <ImagePicker
          template={saved!}
          name={draft.name || saved!.name}
          onCancel={() => setPicking(false)}
          onChanged={(t) => {
            setSaved((cur) => (cur ? { ...cur, art: t.art, imageUrl: t.imageUrl } : cur));
            setPicking(false);
          }}
        />
      </ModalDialog>

      {CHECKLIST_SECTIONS.map((sec) => {
        const rows = draft.items.filter((i) => i.section === sec);
        return (
          <div key={sec} className="card check-section" data-testid={`template-section-${sec}`}>
            <h3>
              <ListChecks className="card-title-icon" />
              {CHECKLIST_SECTION_LABELS[sec]}
              <span className="tab-count">{rows.length}</span>
            </h3>
            {rows.map((i) => (
              <div key={i.key} className="check-row">
                <span className="check-bullet" aria-hidden="true" />
                <div className="grow" style={{ minWidth: 0 }}>
                  <InlineEdit className="title" value={i.title} label={`Edit “${i.title}”`} onSave={(t) => setItem(i.key, t)} />
                </div>
                <button className="btn-sm btn-ghost btn-icon remove" aria-label={`Remove ${i.title}`} onClick={() => removeItem(i.key)}>
                  <X />
                </button>
              </div>
            ))}
            <AddRow onAdd={(t) => addItem(sec, t)} label={`Add an item to ${CHECKLIST_SECTION_LABELS[sec].toLowerCase()}`} />
          </div>
        );
      })}
    </div>
  );
}

/** "+ Add item" at the bottom of a section: type and press Enter. */
function AddRow({ onAdd, label }: { onAdd: (title: string) => void; label: string }) {
  const [value, setValue] = useState("");
  return (
    <form
      className="check-row check-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!value.trim()) return;
        onAdd(value.trim());
        setValue("");
      }}
    >
      <Plus className="muted" />
      <input className="inline-edit-input grow" aria-label={label} placeholder="Add an item…" maxLength={300} value={value} onChange={(e) => setValue(e.target.value)} />
    </form>
  );
}

/** Crops a picked image to the card picture's shape (16:7) and sends it as a JPEG. */
async function toCardImage(file: File, width = 960, height = 420): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.max(width / bitmap.width, height / bitmap.height);
  const sw = width / scale;
  const sh = height / scale;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - sw) / 2, (bitmap.height - sh) / 2, sw, sh, 0, 0, width, height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't read this image"))), "image/jpeg", 0.86));
}

/** Change Image: a built-in illustration, automatic (from the name), or an uploaded image. Applies at once. */
function ImagePicker({ template, name, onCancel, onChanged }: { template: ChecklistTemplateRow; name: string; onCancel: () => void; onChanged: (t: ChecklistTemplateRow) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const current: ChecklistArt | "auto" | "image" = template.imageUrl ? "image" : (template.art ?? "auto");

  async function apply(body: { art: ChecklistArt | null } | Blob) {
    setBusy(true);
    setError(null);
    try {
      onChanged((await api<{ template: ChecklistTemplateRow }>(`/api/checklist-templates/${template.id}/image`, { method: "PUT", body })).template);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="dialog-body stack">
        <div className="stack-sm">
          <h3>Change Image</h3>
          <p className="muted small" style={{ margin: 0 }}>
            Pick an illustration or upload your own. It shows on this checklist&apos;s card.
          </p>
        </div>
        {error && (
          <div className="error">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}
        <div className="image-options" role="radiogroup" aria-label="Image">
          <button type="button" role="radio" aria-checked={current === "auto"} className="image-option" disabled={busy} onClick={() => void apply({ art: null })}>
            <TemplateArt name={name} art={artFor(name)} />
            <span>
              <Sparkles /> Automatic
            </span>
          </button>
          {CHECKLIST_ART.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={current === k} className="image-option" disabled={busy} onClick={() => void apply({ art: k })}>
              <TemplateArt name={name} art={k} />
              <span>{ART[k].label}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="dialog-actions">
        <button type="button" style={{ marginRight: "auto" }} disabled={busy} onClick={() => fileInput.current?.click()}>
          <Upload />
          {busy ? "Saving…" : "Upload Image…"}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          aria-label="Upload Image"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            try {
              await apply(await toCardImage(f));
            } catch {
              setError("Couldn't read this image. Use a JPEG, PNG or WebP picture.");
            }
          }}
        />
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
