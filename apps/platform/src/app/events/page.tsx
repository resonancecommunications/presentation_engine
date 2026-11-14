"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { EVENT_STATUS_LABELS, EVENT_STATUSES, type EventStatus } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtTime } from "@/lib/format";
import type { EventRow } from "@/lib/types";

export default function EventsPage() {
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [filter, setFilter] = useState<"active" | "all" | EventStatus>("active");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const qs =
      filter === "active" ? "" : filter === "all" ? "?includeArchived=true" : `?status=${filter}`;
    setEvents(null);
    api<{ events: EventRow[] }>(`/api/events${qs}`)
      .then((r) => setEvents(r.events))
      .catch((e) => setError(errorMessage(e)));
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
          <Link href="/events/new" className="btn btn-primary">
            + New event
          </Link>
        </div>
      </div>

      {error && <div className="error">{error}</div>}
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
