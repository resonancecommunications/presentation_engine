"use client";

import { useRef, useState } from "react";
import { AlertCircle, Download, FilePlus2, Files as FilesIcon, Globe, History, Link2, Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import { confirmDialog, Menu, promptDialog } from "@/components/ui";
import { FileIcon } from "@/components/fileIcons";
import { ACCEPTED_EXTENSIONS, FILE_CATEGORIES, FILE_CATEGORY_LABELS, LINK_MIME, type FileCategory } from "@resonance/shared";
import { TransitionCard } from "./PresentationPanel";
import { api, errorMessage } from "@/lib/api";
import { uploadFile } from "@/lib/upload";
import { fmtBytes, fmtDateTime } from "@/lib/format";
import type { DeviceRow, FileRow, FileVersionRow, ItemRow } from "@/lib/types";

interface Props {
  eventId: string;
  files: FileRow[];
  items: ItemRow[];
  devices: DeviceRow[];
  readOnly: boolean;
  onChanged: () => Promise<void>;
  onError: (msg: string) => void;
}

interface UploadJob {
  key: string;
  name: string;
  progress: number;
  error?: string;
  abort: () => void;
}

const ACCEPT = ACCEPTED_EXTENSIONS.join(",");

export function FilesPanel({ eventId, files, items, devices, readOnly, onChanged, onError }: Props) {
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const [dragging, setDragging] = useState(false);
  // Filter by kind of file; only kinds the event has are offered.
  const [kind, setKind] = useState<FileCategory | "all">("all");
  const kinds = FILE_CATEGORIES.filter((c) => files.some((f) => f.category === c));
  const activeKind = kind !== "all" && kinds.includes(kind) ? kind : "all";
  const shown = activeKind === "all" ? files : files.filter((f) => f.category === activeKind);
  const inputRef = useRef<HTMLInputElement>(null);
  // Sync badges only for computers assigned to this event.
  const activeDevices = devices.filter((d) => !d.revokedAt);

  function start(url: string, file: File) {
    const key = `${file.name}-${Math.random()}`;
    const { promise, abort } = uploadFile(url, file, (p) =>
      setJobs((js) => js.map((j) => (j.key === key ? { ...j, progress: p } : j))),
    );
    setJobs((js) => [...js, { key, name: file.name, progress: 0, abort }]);
    promise
      .then(async () => {
        setJobs((js) => js.filter((j) => j.key !== key));
        await onChanged();
      })
      .catch((err) => setJobs((js) => js.map((j) => (j.key === key ? { ...j, error: errorMessage(err) } : j))));
  }

  function uploadMany(list: FileList | null) {
    if (!list) return;
    for (const f of Array.from(list)) start(`/api/events/${eventId}/files`, f);
  }

  const itemTitle = new Map(items.map((i) => [i.id, i.title]));

  return (
    <div className="stack-lg">
      <TransitionCard eventId={eventId} readOnly={readOnly} onError={onError} />
      {!readOnly && (
        <div
          className={`dropzone ${dragging ? "dragging" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            uploadMany(e.dataTransfer.files);
          }}
        >
          <span className="dz-icon">
            <Upload />
          </span>
          <div className="grow">
            <div className="strong">Drop files here to upload</div>
            <div className="muted small">Presentations, videos, images, audio, PDF and HTML/ZIP web content.</div>
          </div>
          <div className="row">
            <AddLinkButton eventId={eventId} onAdded={onChanged} />
            <button className="btn-primary" onClick={() => inputRef.current?.click()}>
              <Plus />
              Choose files
            </button>
          </div>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              uploadMany(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      )}

      {jobs.length > 0 && (
        <div className="card stack">
          {jobs.map((j) => (
            <div key={j.key} className="upload-row">
              <span className="small strong truncate">{j.name}</span>
              <button className="btn-sm btn-ghost btn-icon" aria-label={j.error ? "Dismiss" : "Cancel upload"} onClick={j.error ? () => setJobs((js) => js.filter((x) => x.key !== j.key)) : j.abort}>
                <X />
              </button>
              {j.error ? (
                <div className="error" style={{ gridColumn: "1 / -1" }}>
                  <AlertCircle />
                  <span>{j.error}</span>
                </div>
              ) : (
                <div className="row-nowrap" style={{ gridColumn: "1 / -1" }}>
                  <div className="progress grow">
                    <div style={{ width: `${Math.round(j.progress * 100)}%` }} />
                  </div>
                  <span className="xsmall muted mono" style={{ width: 64, textAlign: "right" }}>
                    {j.progress >= 1 ? "Verifying…" : `${Math.round(j.progress * 100)}%`}
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {files.length === 0 && jobs.length === 0 && (
        <div className="card empty">
          <FilesIcon />
          <strong>No files yet</strong>
          <span>Upload the presentations, videos and documents for this event.</span>
        </div>
      )}

      {files.length > 0 && (
        <div className="filter-chips" role="group" aria-label="Show files of kind" data-testid="file-filter">
          <button type="button" aria-pressed={activeKind === "all"} onClick={() => setKind("all")}>
            All <span className="chip-count">{files.length}</span>
          </button>
          {kinds.map((c) => (
            <button key={c} type="button" aria-pressed={activeKind === c} onClick={() => setKind(c)}>
              {FILE_CATEGORY_LABELS[c]} <span className="chip-count">{files.filter((f) => f.category === c).length}</span>
            </button>
          ))}
        </div>
      )}

      {files.length > 0 && (
        <div className="file-list">
          {shown.map((f) => (
            <FileCard
              key={`${f.id}-v${f.currentVersion}`}
              file={f}
              itemTitles={f.itemIds.map((id) => itemTitle.get(id) ?? "?")}
              activeDevices={activeDevices}
              readOnly={readOnly}
              onNewVersion={(file) => start(`/api/files/${f.id}/versions`, file)}
              onChanged={onChanged}
              onError={onError}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function FileCard({
  file,
  itemTitles,
  activeDevices,
  readOnly,
  onNewVersion,
  onChanged,
  onError,
}: {
  file: FileRow;
  itemTitles: string[];
  activeDevices: DeviceRow[];
  readOnly: boolean;
  onNewVersion: (f: File) => void;
  onChanged: () => Promise<void>;
  onError: (m: string) => void;
}) {
  const [showVersions, setShowVersions] = useState(false);
  const [versions, setVersions] = useState<FileVersionRow[] | null>(null);
  const versionInput = useRef<HTMLInputElement>(null);

  async function toggleVersions() {
    if (!showVersions && !versions) {
      try {
        const r = await api<{ file: { versions: FileVersionRow[] } }>(`/api/files/${file.id}`);
        setVersions(r.file.versions);
      } catch (err) {
        return onError(errorMessage(err));
      }
    }
    setShowVersions((s) => !s);
  }

  async function rename() {
    const name = await promptDialog({ title: "Rename file", input: { label: "File name", value: file.displayName }, confirmLabel: "Rename" });
    if (!name || name === file.displayName) return;
    try {
      await api(`/api/files/${file.id}`, { method: "PATCH", body: { displayName: name } });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function remove() {
    const used = itemTitles.length ? ` It is used by: ${itemTitles.join(", ")}.` : "";
    if (!(await confirmDialog({ title: `Delete “${file.displayName}”?`, message: `All its versions are deleted.${used}`, confirmLabel: "Delete file", danger: true }))) return;
    try {
      await api(`/api/files/${file.id}`, { method: "DELETE" });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  const syncedCurrent = file.sync.filter((s) => s.isCurrent && s.status === "synced").length;
  const isLink = file.current.mimeType === LINK_MIME;

  async function changeUrl() {
    const url = await promptDialog({ title: "Change web address", input: { label: "Address", type: "url", placeholder: "https://…" }, confirmLabel: "Save" });
    if (!url) return;
    try {
      await api(`/api/files/${file.id}/link`, { body: { url } });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <div className="file-row">
      <div className="file-main">
        <span className={`ftile c-${file.category}`}>{isLink ? <Globe /> : <FileIcon category={file.category} />}</span>
        <div className="stack-sm" style={{ minWidth: 0, gap: 3 }}>
          <div className="row">
            <span className="item-title">{file.displayName}</span>
            <span className="badge no-dot">{isLink ? "Web link · needs internet" : FILE_CATEGORY_LABELS[file.category]}</span>
            <span className="badge badge-accent no-dot">v{file.currentVersion}</span>
          </div>
          <div className="muted small">
            {fmtBytes(file.current.sizeBytes)} · uploaded {fmtDateTime(file.current.uploadedAt)}
            {file.current.uploadedByName ? ` by ${file.current.uploadedByName}` : ""}
            {" · "}
            {itemTitles.length ? <span className="text-2">Used by {itemTitles.join(", ")}</span> : <span>Not assigned to a program item</span>}
          </div>
          {activeDevices.length > 0 && (
            <div className="sync-pills">
              {activeDevices.map((d) => {
                const s = file.sync.find((x) => x.deviceId === d.id);
                const label = !s ? "not synced" : !s.isCurrent ? `outdated (v${s.version})` : s.status;
                const cls = s?.isCurrent && s.status === "synced" ? "badge-ok" : s ? "badge-warn" : "s-pending";
                return (
                  <span key={d.id} className={`badge ${cls}`} title={s?.error ?? undefined}>
                    {d.name}: {label}
                  </span>
                );
              })}
              <span className={`xsmall ${syncedCurrent === activeDevices.length ? "early" : "late"}`}>
                On {syncedCurrent}/{activeDevices.length} presentation computer{activeDevices.length === 1 ? "" : "s"}
              </span>
            </div>
          )}
        </div>
        <div className="file-actions">
          <a className="btn btn-sm btn-ghost btn-icon" href={`/api/files/${file.id}/content`} aria-label={`Download ${file.displayName}`} title="Download">
            <Download />
          </a>
          <Menu
            label={`More actions for ${file.displayName}`}
            items={[
              { label: showVersions ? "Hide versions" : "Version history", icon: <History />, onSelect: () => void toggleVersions() },
              !readOnly && (isLink ? { label: "Change address", icon: <Link2 />, onSelect: () => void changeUrl() } : { label: "Upload new version", icon: <FilePlus2 />, onSelect: () => versionInput.current?.click() }),
              !readOnly && { label: "Rename", icon: <Pencil />, onSelect: () => void rename() },
              !readOnly && { label: "Delete", icon: <Trash2 />, danger: true, separated: true, onSelect: () => void remove() },
            ]}
          />
          {!readOnly && (
            <input
              ref={versionInput}
              type="file"
              hidden
              accept={ACCEPT}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onNewVersion(f);
                e.target.value = "";
              }}
            />
          )}
        </div>
      </div>
      {showVersions && versions && (
        <div className="versions">
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>Original name</th>
                <th>Size</th>
                <th>Uploaded</th>
                <th>SHA-256</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.version}>
                  <td className="cell-strong">
                    v{v.version}
                    {v.version === file.currentVersion ? <span className="muted"> · current</span> : ""}
                  </td>
                  <td>{v.originalName}</td>
                  <td>{fmtBytes(v.sizeBytes)}</td>
                  <td>
                    {fmtDateTime(v.uploadedAt)}
                    {v.uploadedByName ? ` · ${v.uploadedByName}` : ""}
                  </td>
                  <td className="code muted">{v.sha256.slice(0, 16)}…</td>
                  <td>
                    <a href={`/api/files/${file.id}/content?version=${v.version}`}>Download</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Adds a web link (shown live in the presentation window; needs internet at the venue). */
function AddLinkButton({ eventId, onAdded }: { eventId: string; onAdded: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);

  const show = () => {
    setOpen(true);
    setError(null);
    ref.current?.showModal();
  };
  const close = () => {
    ref.current?.close();
    setOpen(false);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/events/${eventId}/links`, { body: { title, url } });
      setTitle("");
      setUrl("");
      close();
      await onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button onClick={show}>
        <Link2 />
        Add web link
      </button>
      <dialog ref={ref} className="dialog" onClose={() => setOpen(false)}>
        {open && (
          <form onSubmit={submit}>
            <div className="dialog-body">
              <h3>Add a web link</h3>
              <p className="muted small">Shown live in the presentation window. Needs internet at the venue during the event.</p>
              {error && (
                <div className="error">
                  <AlertCircle />
                  <span>{error}</span>
                </div>
              )}
              <fieldset disabled={busy} className="stack">
                <label>
                  Title
                  <input autoFocus required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Live poll" />
                </label>
                <label>
                  Address
                  <input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
                </label>
              </fieldset>
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn-ghost" onClick={close}>
                Cancel
              </button>
              <button className="btn-primary" disabled={busy}>
                Add link
              </button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
