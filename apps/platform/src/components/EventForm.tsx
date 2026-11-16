"use client";

import { useEffect, useState, useId } from "react";
import { TopbarActions } from "@/components/AppShell";
import { AlertCircle } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { fromLocalInput, toLocalInput } from "@/lib/format";
import type { EventRow, UserRow } from "@/lib/types";

export interface EventFormValues {
  title: string;
  description: string;
  venue: string;
  startsAt: string;
  endsAt: string;
  coordinatorId: string;
  remarks: string;
}

export function valuesFromEvent(e?: EventRow): EventFormValues {
  return {
    title: e?.title ?? "",
    description: e?.description ?? "",
    venue: e?.venue ?? "",
    startsAt: toLocalInput(e?.startsAt),
    endsAt: toLocalInput(e?.endsAt),
    coordinatorId: e?.coordinatorId ?? "",
    remarks: e?.remarks ?? "",
  };
}

/** Converts form values to an API payload. */
export function toPayload(v: EventFormValues) {
  return {
    title: v.title,
    description: v.description,
    venue: v.venue,
    startsAt: fromLocalInput(v.startsAt),
    endsAt: fromLocalInput(v.endsAt),
    coordinatorId: v.coordinatorId || null,
    remarks: v.remarks,
  };
}

export function EventForm({
  initial,
  submitLabel,
  onSubmit,
  disabled,
  submitInTitleBar,
}: {
  initial: EventFormValues;
  submitLabel: string;
  onSubmit: (values: EventFormValues) => Promise<void>;
  disabled?: boolean;
  /** Put the submit button in the page's title bar (the event's Event details page). */
  submitInTitleBar?: boolean;
}) {
  const formId = useId();
  const [v, setV] = useState(initial);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => setV(initial), [initial]);
  useEffect(() => {
    api<{ users: UserRow[] }>("/api/users").then((r) => setUsers(r.users.filter((u) => u.isActive))).catch(() => {});
  }, []);

  const set = (k: keyof EventFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setV((prev) => {
      const next = { ...prev, [k]: e.target.value };
      // Keep the end after the start when the start moves past it.
      if (k === "startsAt" && next.startsAt && (!next.endsAt || next.endsAt < next.startsAt)) {
        next.endsAt = next.startsAt;
      }
      return next;
    });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(v);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit} id={formId}>
      {submitInTitleBar && !disabled && (
        <TopbarActions>
          <button className="btn-primary" type="submit" form={formId} disabled={busy}>
            {busy ? "Saving…" : submitLabel}
          </button>
        </TopbarActions>
      )}
      {error && (
        <div className="error">
          <AlertCircle />
          <span>{error}</span>
        </div>
      )}
      <fieldset disabled={disabled || busy} className="stack-lg">
        <label>
          Title
          <input required maxLength={200} value={v.title} onChange={set("title")} />
        </label>
        <div className="grid-2">
          <label>
            Starts
            <input type="datetime-local" required value={v.startsAt} onChange={set("startsAt")} />
          </label>
          <label>
            Ends
            <input type="datetime-local" required value={v.endsAt} min={v.startsAt} onChange={set("endsAt")} />
          </label>
        </div>
        <div className="grid-2">
          <label>
            Venue
            <input maxLength={300} value={v.venue} onChange={set("venue")} />
          </label>
          <label>
            Assigned coordinator
            <select value={v.coordinatorId} onChange={set("coordinatorId")}>
              <option value="">Unassigned</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Description
          <textarea maxLength={5000} value={v.description} onChange={set("description")} />
        </label>
        <label>
          Event remarks
          <span className="hint">Notes for the team running the event.</span>
          <textarea maxLength={10000} value={v.remarks} onChange={set("remarks")} />
        </label>
        {!submitInTitleBar && (
          <div className="row" style={{ paddingTop: 4 }}>
            <button className="btn-primary">{busy ? "Saving…" : submitLabel}</button>
          </div>
        )}
      </fieldset>
    </form>
  );
}
