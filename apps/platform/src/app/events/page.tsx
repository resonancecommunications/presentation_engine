"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { EVENT_STATUS_LABELS, EVENT_STATUSES, type EventStatus } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { kv } from "@/lib/offline/idb";
import { fmtDate, fmtTime } from "@/lib/format";
import type { EventRow } from "@/lib/types";

export default function EventsPage() {
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [filter, setFilter] = useState<"active" | "all" | EventStatus>("active");
  const [error, setError] = useState<string | null>(null);
  const [offlineAt, setOfflineAt] = useState<number | null>(null);

  useEffect(() => {
    const qs =
      filter === "active" ? "" : filter === "all" ? "?includeArchived=true" : `?status=${filter}`;
    setEvents(null);
    const key = `events:${filter}`;
    api<{ events: EventRow[] }>(`/api/events${qs}`)
      .then((r) => {
        setEvents(r.events);
        setOfflineAt(null);
        void kv.set(key, { events: r.events, savedAt: Date.now() });
      })
      .catch(async (e) => {
        // Offline: show the list this device saw last.
        const snap = e instanceof TypeError ? await kv.get<{ events: EventRow[]; savedAt: number }>(key) : undefined;
        if (snap) {
          setEvents(snap.events);
          setOfflineAt(snap.savedAt);
        } else setError(errorMessage(e));
      });
  }, [filter]);

  const now = Date.now();
  const upcoming = events?.filter((e) => new Date(e.endsAt).getTime() >= now) ?? [];
  const past = (events?.filter((e) => new Date(e.endsAt).getTime() < now) ?? []).reverse();

  return (
    <div className="stack">
      <div className="spread">
        <h1>Events</h1>
        <div className="row">
          <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Filter">
            <option value="active">Active (not archived)</option>
            <option value="all">All events</option>
            {EVENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {EVENT_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          <Link href="/events/new" className="btn btn-primary" aria-disabled={!!offlineAt} style={offlineAt ? { pointerEvents: "none", opacity: 0.5 } : undefined}>
            + New event
          </Link>
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {offlineAt && (
        <div className="notice">Offline — showing the list saved on this device. Events you opened before are available offline.</div>
      )}
      {!events && !error && <p className="muted">Loading…</p>}
      {events && events.length === 0 && (
        <div className="card muted">No events yet. Create the first one with “New event”.</div>
      )}

      {upcoming.length > 0 && <EventGroup title="Upcoming & live" events={upcoming} />}
      {past.length > 0 && <EventGroup title="Past" events={past} />}
    </div>
  );
}

function EventGroup({ title, events }: { title: string; events: EventRow[] }) {
  return (
    <section className="stack">
      <h2 className="muted">{title}</h2>
      <div className="event-list">
        {events.map((e) => (
          <Link key={e.id} href={`/events/${e.id}`} className="card event-card">
            <div>
              <div className="item-title">{e.title}</div>
              <div className="muted small">
                {fmtDate(e.startsAt)} · {fmtTime(e.startsAt)}–{fmtTime(e.endsAt)}
                {e.venue ? ` · ${e.venue}` : ""}
              </div>
            </div>
            <span className={`badge s-${e.status}`}>{EVENT_STATUS_LABELS[e.status]}</span>
            <div className="muted small">
              {e.itemCount ?? 0} program item{e.itemCount === 1 ? "" : "s"}
              {e.coordinatorName ? ` · Coordinator: ${e.coordinatorName}` : ""}
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
