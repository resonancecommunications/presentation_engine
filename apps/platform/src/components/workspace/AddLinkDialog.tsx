"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import type { FileRow } from "@/lib/types";

/**
 * Adds a live web link (shown in the presentation window; needs internet at
 * the venue). Opened from a program item's Add file menu; the new link is
 * handed back so the item can use it.
 */
export function AddLinkDialog({ eventId, open, onClose, onAdded }: { eventId: string; open: boolean; onClose: () => void; onAdded: (file: FileRow) => Promise<void> }) {
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (open && !ref.current?.open) {
      setError(null);
      ref.current?.showModal();
    }
    if (!open && ref.current?.open) ref.current.close();
  }, [open]);
  const close = () => onClose();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { file } = await api<{ file: FileRow }>(`/api/events/${eventId}/links`, { body: { title, url } });
      setTitle("");
      setUrl("");
      close();
      await onAdded(file);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <dialog ref={ref} className="dialog" onClose={() => onClose()}>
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
