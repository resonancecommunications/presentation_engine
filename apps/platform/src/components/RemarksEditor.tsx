"use client";

import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/api";
import { syncEngine } from "@/lib/offline/sync";

/**
 * Remarks that work offline: saved as an operation carrying the text the
 * coordinator started from, so a concurrent edit elsewhere is merged instead
 * of overwritten.
 */
export function RemarksEditor({
  eventId,
  itemId,
  value,
  label = "Remarks",
  disabled,
  onError,
}: {
  eventId: string;
  /** Omit for event remarks. */
  itemId?: string;
  value: string | null;
  label?: string;
  disabled?: boolean;
  onError: (m: string) => void;
}) {
  const [text, setText] = useState(value ?? "");
  const [base, setBase] = useState(value);
  const [saved, setSaved] = useState(false);

  // Follow outside changes while the field is not being edited.
  useEffect(() => {
    if ((text || "") === (base ?? "")) {
      setText(value ?? "");
      setBase(value);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const dirty = text.trim() !== (base ?? "").trim();

  async function save() {
    try {
      const next = text.trim() || null;
      await syncEngine.submit(
        itemId
          ? { kind: "item.remarks", eventId, itemId, baseValue: base, value: next }
          : { kind: "event.remarks", eventId, baseValue: base, value: next },
      );
      setBase(next);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <div className="stack-sm">
      <label>
        {label}
        <textarea value={text} maxLength={itemId ? 5000 : 10000} disabled={disabled} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="row">
        <button className={`btn-sm ${dirty ? "btn-primary" : ""}`} disabled={disabled || !dirty} onClick={() => void save()}>
          Save Remarks
        </button>
        {saved && <span className="small muted">Saved{syncEngine.state.online ? "" : " on this device — syncs when online"}</span>}
      </div>
    </div>
  );
}
