"use client";

import { useRef, useState } from "react";
import { Clapperboard, Download, RefreshCw, Trash2, Upload } from "lucide-react";
import { confirmDialog, Menu } from "@/components/ui";
import { FileIcon } from "@/components/fileIcons";
import { errorMessage } from "@/lib/api";
import { fmtBytes, fmtDate, fmtDateTime } from "@/lib/format";
import type { TransitionVideoInfo } from "@/lib/types";
import { uploadFile } from "@/lib/upload";

/**
 * One transition video: preview, upload / replace (with progress) and remove.
 * Used for the default (Admin → Branding) and for an event's own video.
 */
export function TransitionVideo({
  video,
  previewUrl,
  uploadUrl,
  onUploaded,
  onRemove,
  canEdit,
  onError,
  variant = "preview",
  badge,
}: {
  video: TransitionVideoInfo | null;
  previewUrl: string | null;
  uploadUrl: string;
  onUploaded: () => Promise<void> | void;
  onRemove: () => Promise<void>;
  canEdit: boolean;
  onError: (m: string) => void;
  /** "row": like an uploaded file in the Files list (no preview). "preview": with a player (Branding). */
  variant?: "preview" | "row";
  /** Row variant: what this video is (e.g. "Default", "This event's own"). */
  badge?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [longWarning, setLongWarning] = useState<string | null>(null);

  async function pick(f: File | undefined) {
    if (!f) return;
    // Warn about long videos (read the duration locally, before uploading).
    const seconds = await new Promise<number | null>((resolve) => {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.onloadedmetadata = () => resolve(Number.isFinite(v.duration) ? v.duration : null);
      v.onerror = () => resolve(null);
      v.src = URL.createObjectURL(f);
    });
    setLongWarning(seconds && seconds > 10 ? `This video is ${Math.round(seconds)} seconds long. Transitions work best at 2–5 seconds: the next item waits for it.` : null);
    setProgress(0);
    try {
      await uploadFile(uploadUrl, f, setProgress, "PUT").promise;
      await onUploaded();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setProgress(null);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    if (!(await confirmDialog({ title: "Remove this transition video?", message: "Screens stop playing it at the next sync.", confirmLabel: "Remove", danger: true }))) return;
    try {
      await onRemove();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  const fileInput = (
    <input ref={input} type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.m4v,.mov,.webm" hidden onChange={(e) => void pick(e.target.files?.[0])} />
  );

  if (variant === "row") {
    return (
      <div className="stack-sm" data-testid="transition-video">
        {video ? (
          <div className="file-list">
            <div className="file-row">
              <div className="file-main">
                <span className="ftile c-video">
                  <FileIcon category="video" />
                </span>
                <div className="stack-sm" style={{ minWidth: 0, gap: 3 }}>
                  <div className="row">
                    <span className="item-title">{video.originalName}</span>
                    <span className="badge no-dot">Transition video</span>
                    {badge && <span className="badge badge-accent no-dot">{badge}</span>}
                  </div>
                  <div className="muted small">
                    {fmtBytes(video.sizeBytes)} · uploaded {fmtDateTime(video.createdAt)}
                    {progress !== null ? ` · uploading a replacement… ${Math.round(progress * 100)}%` : ""}
                  </div>
                </div>
                <div className="file-actions">
                  {previewUrl && (
                    <a className="btn btn-sm btn-ghost btn-icon" href={previewUrl} aria-label={`Download ${video.originalName}`} title="Download">
                      <Download />
                    </a>
                  )}
                  {canEdit && (
                    <Menu
                      label={`More actions for ${video.originalName}`}
                      items={[
                        { label: "Replace video", icon: <RefreshCw />, onSelect: () => input.current?.click() },
                        { label: "Remove", icon: <Trash2 />, danger: true, separated: true, onSelect: () => void remove() },
                      ]}
                    />
                  )}
                  {canEdit && fileInput}
                </div>
              </div>
            </div>
          </div>
        ) : (
          canEdit && (
            <div className="row">
              {fileInput}
              <button className="btn-sm" disabled={progress !== null} onClick={() => input.current?.click()}>
                <Upload />
                {progress !== null ? `Uploading… ${Math.round(progress * 100)}%` : "Upload this event's own video"}
              </button>
            </div>
          )
        )}
        {longWarning && <div className="notice small">{longWarning}</div>}
      </div>
    );
  }

  return (
    <div className="stack" data-testid="transition-video">
      {video && previewUrl ? (
        <div className="stack-sm">
          <video className="transition-preview" src={previewUrl} controls muted playsInline preload="metadata" />
          <span className="muted small">
            {video.originalName} · {fmtBytes(video.sizeBytes)} · uploaded {fmtDate(video.createdAt)}
          </span>
        </div>
      ) : (
        <div className="row muted small">
          <Clapperboard />
          No video uploaded.
        </div>
      )}
      {longWarning && <div className="notice small">{longWarning}</div>}
      {canEdit && (
        <div className="row">
          <input ref={input} type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.m4v,.mov,.webm" hidden onChange={(e) => void pick(e.target.files?.[0])} />
          <button className="btn-sm" disabled={progress !== null} onClick={() => input.current?.click()}>
            <Upload />
            {progress !== null ? `Uploading… ${Math.round(progress * 100)}%` : video ? "Replace video" : "Upload video"}
          </button>
          {video && (
            <button className="btn-sm btn-ghost" disabled={progress !== null} onClick={() => void remove()}>
              <Trash2 />
              Remove
            </button>
          )}
        </div>
      )}
    </div>
  );
}
