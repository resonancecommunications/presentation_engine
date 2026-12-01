"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CalendarPlus, ChevronRight, Clock, ExternalLink, ListOrdered, MapPin, Plus, Search, Trash2, UserRound, WifiOff, AlertCircle } from "lucide-react";
import { EVENT_STATUS_LABELS, EVENT_STATUSES, type EventStatus } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { kv } from "@/lib/offline/idb";
import { fmtDate, fmtTime } from "@/lib/format";
import type { EventRow } from "@/lib/types";
import { confirmDialog, Menu } from "@/components/ui";
import { useMe, PageHeader } from "@/components/AppShell";

type Filter = "active" | "all" | EventStatus;

export default function EventsPage() {
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [filter, setFilter] = useState<Filter>("active");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [offlineAt, setOfflineAt] = useState<number | null>(null);

  useEffect(() => {
    const qs = filter === "active" ? "" : filter === "all" ? "?includeArchived=true" : `?status=${filter}`;
    setEvents(null);
    setError(null);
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

  const viewer = useMe()?.role === "viewer";

  /** Delete event (options menu). The platform only deletes drafts; others are archived on their Status page. */
  async function remove(e: EventRow) {
    if (
      !(await confirmDialog({
        title: `Delete “${e.title}”?`,
        message: "The draft event and its program are deleted permanently.",
        confirmLabel: "Delete Event",
        danger: true,
      }))
    )
      return;
    try {
      await api(`/api/events/${e.id}`, { method: "DELETE" });
      setEvents((list) => list?.filter((x) => x.id !== e.id) ?? null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  const q = query.trim().toLowerCase();
  const shown = events?.filter((e) => !q || `${e.title} ${e.venue ?? ""} ${e.coordinatorName ?? ""}`.toLowerCase().includes(q)) ?? [];
  const now = Date.now();
  const upcoming = shown.filter((e) => new Date(e.endsAt).getTime() >= now);
  const past = shown.filter((e) => new Date(e.endsAt).getTime() < now).reverse();

  const chip = (value: Filter, label: string) => (
    <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
      {label}
    </button>
  );

  return (
    <div>
      <PageHeader
        title="Events"
        subtitle="Plan programs, prepare files and run every event live."
        actions={
          viewer ? undefined : (
            <Link href="/events/new" className="btn btn-primary" aria-disabled={!!offlineAt} style={offlineAt ? { pointerEvents: "none" } : undefined}>
              <Plus />
              New Event
            </Link>
          )
        }
      />

      <div className="toolbar toolbar-stacked">
        <div className="search">
          <Search />
          <input type="search" placeholder="Search events, venues, coordinators" aria-label="Search events" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="filter-chips" role="group" aria-label="Filter by status">
          {chip("active", "Active")}
          {chip("all", "All")}
          {EVENT_STATUSES.map((s) => chip(s, EVENT_STATUS_LABELS[s]))}
        </div>
      </div>

      <div className="stack-lg">
        {error && (
          <div className="error">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}
        {offlineAt && (
          <div className="notice">
            <WifiOff />
            <span>
              <strong>Offline.</strong> Showing the list saved on this device. Events you opened before are available.
            </span>
          </div>
        )}
        {!events && !error && (
          <div className="event-list">
            {[0, 1, 2].map((i) => (
              <div key={i} className="event-row" style={{ gridTemplateColumns: "56px 1fr" }}>
                <div className="skeleton" style={{ height: 52 }} />
                <div className="stack-sm">
                  <div className="skeleton" style={{ height: 16, width: "40%" }} />
                  <div className="skeleton" style={{ height: 12, width: "60%" }} />
                </div>
              </div>
            ))}
          </div>
        )}
        {events && events.length === 0 && (
          <div className="card empty">
            <CalendarPlus />
            <strong>No events yet</strong>
            {viewer ? (
              <span>Scan an event's QR code from the administrator to see it here.</span>
            ) : (
              <>
                <span>Create the first event to start building its program.</span>
                <Link href="/events/new" className="btn btn-primary" style={{ marginTop: 8 }}>
                  <Plus />
                  New Event
                </Link>
              </>
            )}
          </div>
        )}
        {events && events.length > 0 && shown.length === 0 && (
          <div className="card empty">
            <Search />
            <strong>No matching events</strong>
            <span>Try another search or filter.</span>
          </div>
        )}

        {upcoming.length > 0 && <EventGroup title="Upcoming & Live" events={upcoming} options={!viewer && !offlineAt} onDelete={remove} />}
        {past.length > 0 && <EventGroup title="Past" events={past} options={!viewer && !offlineAt} onDelete={remove} />}
      </div>
    </div>
  );
}

function EventGroup({ title, events, options, onDelete }: { title: string; events: EventRow[]; options: boolean; onDelete: (e: EventRow) => void }) {
  return (
    <section className="stack">
      <div className="section-title">
        <h2>{title}</h2>
        <span className="count">{events.length}</span>
      </div>
      <div className="event-list">
        {events.map((e) => {
          const d = new Date(e.startsAt);
          return (
            <div key={e.id} className={`event-row ${e.status === "live" ? "is-live" : ""}`} data-testid="event-row">
              <div className="date-tile" aria-hidden="true">
                <div className="m">{d.toLocaleDateString([], { month: "short" })}</div>
                <div className="d">{d.getDate()}</div>
              </div>
              <div style={{ minWidth: 0 }}>
                {/* The link covers the whole row (::after); the options menu sits above it. */}
                <Link href={`/events/${e.id}`} className="event-link title truncate">
                  {e.title}
                </Link>
                <div className="meta">
                  <span>
                    <Clock />
                    {fmtDate(e.startsAt)} · {fmtTime(e.startsAt)}–{fmtTime(e.endsAt)}
                  </span>
                  {e.venue && (
                    <span>
                      <MapPin />
                      {e.venue}
                    </span>
                  )}
                  {e.coordinatorName && (
                    <span>
                      <UserRound />
                      {e.coordinatorName}
                    </span>
                  )}
                </div>
              </div>
              <span className="count meta">
                <span>
                  <ListOrdered />
                  {e.itemCount ?? 0} item{e.itemCount === 1 ? "" : "s"}
                </span>
              </span>
              <span className={`badge s-${e.status}`}>{EVENT_STATUS_LABELS[e.status]}</span>
              {options ? (
                <Menu
                  label={`Options for ${e.title}`}
                  items={[
                    { label: "Open Event", icon: <ExternalLink />, href: `/events/${e.id}` },
                    e.status === "draft"
                      ? { label: "Delete Event", icon: <Trash2 />, danger: true, separated: true, onSelect: () => onDelete(e) }
                      : { label: "Delete Event (drafts only; archive it instead)", icon: <Trash2 />, disabled: true, separated: true },
                  ]}
                />
              ) : (
                <ChevronRight />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
