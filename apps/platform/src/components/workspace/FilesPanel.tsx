"use client";

import { useRef, useState } from "react";
import { ACCEPTED_EXTENSIONS, FILE_CATEGORY_LABELS, LINK_MIME } from "@resonance/shared";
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
    <div className="stack">
      {!readOnly && (
        <div
          className={`card dropzone ${dragging ? "dragging" : ""}`}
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
          <div>
            <strong>Drop files here</strong> or{" "}
            <button className="btn-sm btn-primary" onClick={() => inputRef.current?.click()}>
              Choose files
            </button>
          </div>
          <div className="muted small">Presentations, videos, images, audio, PDF, HTML/ZIP web content.</div>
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

      {!readOnly && <AddLinkForm eventId={eventId} onAdded={onChanged} />}

      {jobs.map((j) => (
        <div key={j.key} className="card stack" style={{ gap: 6 }}>
          <div className="spread">
            <span>{j.name}</span>
            {j.error ? (
              <button className="btn-sm btn-ghost" onClick={() => setJobs((js) => js.filter((x) => x.key !== j.key))}>
                Dismiss
              </button>
            ) : (
              <button className="btn-sm btn-ghost" onClick={j.abort}>
                Cancel
              </button>
            )}
          </div>
          {j.error ? (
            <div className="error">{j.error}</div>
          ) : (
            <div className="progress">
              <div style={{ width: `${Math.round(j.progress * 100)}%` }} />
              <span className="small">{j.progress >= 1 ? "Verifying…" : `${Math.round(j.progress * 100)}%`}</span>
            </div>
          )}
        </div>
      ))}

      {files.length === 0 && jobs.length === 0 && <div className="card muted">No files uploaded for this event yet.</div>}

      {files.map((f) => (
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
    const name = prompt("File name", file.displayName)?.trim();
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
    if (!confirm(`Delete "${file.displayName}" and all its versions?${used}`)) return;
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
    const url = prompt("New web address (https://…)")?.trim();
    if (!url) return;
    try {
      await api(`/api/files/${file.id}/link`, { body: { url } });
      await onChanged();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div className="spread" style={{ alignItems: "flex-start" }}>
        <div className="stack" style={{ gap: 4 }}>
          <div className="row" style={{ gap: 8 }}>
            <span className="item-title">{file.displayName}</span>
            <span className="badge s-pending">{isLink ? "Web link · needs internet" : FILE_CATEGORY_LABELS[file.category]}</span>
            <span className="badge s-ready">v{file.currentVersion}</span>
          </div>
          <div className="muted small mono">
            {fmtBytes(file.current.sizeBytes)} · uploaded {fmtDateTime(file.current.uploadedAt)}
            {file.current.uploadedByName ? ` by ${file.current.uploadedByName}` : ""} · SHA-256 {file.current.sha256.slice(0, 12)}…
          </div>
          <div className="small">
            {itemTitles.length ? (
              <>Used by: {itemTitles.join(", ")}</>
            ) : (
              <span className="muted">Not assigned to a program item</span>
            )}
          </div>
          {activeDevices.length > 0 && (
            <div className="row small" style={{ gap: 6 }}>
              <span className={syncedCurrent === activeDevices.length ? "early" : "late"}>
                On {syncedCurrent}/{activeDevices.length} presentation computer{activeDevices.length === 1 ? "" : "s"}
              </span>
              {activeDevices.map((d) => {
                const s = file.sync.find((x) => x.deviceId === d.id);
                const label = !s ? "not synced" : !s.isCurrent ? `outdated (v${s.version})` : s.status;
                const cls = s?.isCurrent && s.status === "synced" ? "s-completed" : s ? "s-delayed" : "s-pending";
                return (
                  <span key={d.id} className={`badge ${cls}`} title={s?.error ?? undefined}>
                    {d.name}: {label}
                  </span>
                );
              })}
            </div>
          )}
        </div>
        <div className="item-actions">
          <a className="btn btn-sm btn-ghost" href={`/api/files/${file.id}/content`}>
            Download
          </a>
          <button className="btn-sm btn-ghost" onClick={toggleVersions}>
            {showVersions ? "Hide versions" : "Versions"}
          </button>
          {!readOnly && (
            <>
              {isLink ? (
                <button className="btn-sm" onClick={changeUrl}>
                  Change URL
                </button>
              ) : (
                <button className="btn-sm" onClick={() => versionInput.current?.click()}>
                  New version
                </button>
              )}
              <button className="btn-sm btn-ghost" onClick={rename}>
                Rename
              </button>
              <button className="btn-sm btn-danger" onClick={remove}>
                Delete
              </button>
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
            </>
          )}
        </div>
      </div>
      {showVersions && versions && (
        <table className="small">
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
                <td>v{v.version}{v.version === file.currentVersion ? " (current)" : ""}</td>
                <td>{v.originalName}</td>
                <td>{fmtBytes(v.sizeBytes)}</td>
                <td>
                  {fmtDateTime(v.uploadedAt)}
                  {v.uploadedByName ? ` · ${v.uploadedByName}` : ""}
                </td>
                <td className="mono">{v.sha256.slice(0, 16)}…</td>
                <td>
                  <a href={`/api/files/${file.id}/content?version=${v.version}`}>Download</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function AddLinkForm({ eventId, onAdded }: { eventId: string; onAdded: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <div>
        <button className="btn-sm" onClick={() => setOpen(true)}>
          + Add web link
        </button>
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/events/${eventId}/links`, { body: { title, url } });
      setTitle("");
      setUrl("");
      setOpen(false);
      await onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h3>Add a web link</h3>
      <p className="muted small">Shown live in the presentation window. Requires internet at the venue during the event.</p>
      {error && <div className="error">{error}</div>}
      <fieldset disabled={busy} className="row" style={{ border: 0, padding: 0, margin: 0, alignItems: "flex-end" }}>
        <label style={{ minWidth: 180 }}>
          Title
          <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Live poll" />
        </label>
        <label className="grow" style={{ minWidth: 240 }}>
          Address
          <input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
        </label>
        <button className="btn-primary">Add link</button>
        <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </fieldset>
    </form>
  );
}
