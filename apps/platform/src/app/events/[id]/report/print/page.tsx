"use client";

import Link from "next/link";
import { use, useEffect, useMemo, useState } from "react";
import { ChevronLeft, Printer } from "lucide-react";
import { EVENT_STATUS_LABELS } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtDate, fmtDateTime, fmtTime } from "@/lib/format";
import { buildReport, photoUrl, type ReportData, type ReportPhoto } from "@/lib/report";
import type { Workspace } from "@/lib/types";
import { Wordmark } from "@/components/ui";
import { dayLabel, DayFacts, DayTable, SummaryTiles } from "@/components/report/ReportParts";

/**
 * Printable event report (A4). "Download PDF" opens this page and the
 * browser's print dialog: choose "Save as PDF". No server-side PDF engine.
 */
export default function ReportPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api<Workspace>(`/api/events/${id}`), api<ReportData>(`/api/events/${id}/report`)])
      .then(([w, r]) => {
        setWs(w);
        setData(r);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [id]);

  const report = useMemo(() => (ws ? buildReport(ws.items, ws.checklist) : null), [ws]);

  // Print once the photos have loaded.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("print") !== "1" || !ws || !data) return;
    const imgs = Array.from(document.querySelectorAll<HTMLImageElement>(".report-doc img"));
    void Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => ((i.onload = r), (i.onerror = r)))))).then(() => setTimeout(() => window.print(), 300));
  }, [ws, data]);

  if (error) return <div className="error">{error}</div>;
  if (!ws || !data || !report) return <div className="skeleton" style={{ height: 400 }} />;
  const { event } = ws;
  const { days, summary } = report;
  const note = (day: string) => data.notes.find((n) => n.day === day);
  const photos = (day: string) => data.photos.filter((p) => p.day === day);
  const orphanPhotos = data.photos.filter((p) => p.day !== "" && !days.some((d) => d.key === p.day));

  return (
    <div className="report-print">
      <div className="no-print spread" style={{ marginBottom: 18 }}>
        <Link href={`/events/${id}`} className="btn btn-ghost">
          <ChevronLeft />
          Back to the event
        </Link>
        <button className="btn-primary" onClick={() => window.print()}>
          <Printer />
          Print / Save as PDF
        </button>
      </div>

      <article className="report-doc">
        <header className="report-head">
          <Wordmark sub="Event report" />
          <div className="stack-sm">
            <h1>{event.title}</h1>
            <div className="meta">
              <span>
                {fmtDate(event.startsAt)}
                {fmtDate(event.endsAt) !== fmtDate(event.startsAt) ? ` – ${fmtDate(event.endsAt)}` : ""} · {fmtTime(event.startsAt)}–{fmtTime(event.endsAt)}
              </span>
              {event.venue && <span>{event.venue}</span>}
              {event.coordinatorName && <span>Coordinator: {event.coordinatorName}</span>}
              <span>Status: {EVENT_STATUS_LABELS[event.status]}</span>
            </div>
          </div>
        </header>

        <SummaryTiles s={summary} />

        {note("")?.body && (
          <section className="report-section">
            <h2>Summary</h2>
            <p className="report-note">{note("")!.body}</p>
          </section>
        )}

        {days.map((d) => (
          <section key={d.key} className="report-section report-day">
            <h2>{dayLabel(d, days.length)}</h2>
            <DayFacts day={d} />
            <DayTable day={d} />
            {note(d.key)?.body && (
              <>
                <h3>Notes</h3>
                <p className="report-note">{note(d.key)!.body}</p>
              </>
            )}
            <Photos eventId={id} list={photos(d.key)} />
          </section>
        ))}

        {(photos("").length > 0 || orphanPhotos.length > 0) && (
          <section className="report-section">
            <h2>Photos</h2>
            <Photos eventId={id} list={[...photos(""), ...orphanPhotos]} />
          </section>
        )}

        <footer className="report-foot">
          Generated {fmtDateTime(Date.now())} · Resonance Event Operations
        </footer>
      </article>
    </div>
  );
}

function Photos({ eventId, list }: { eventId: string; list: ReportPhoto[] }) {
  if (!list.length) return null;
  return (
    <div className="photo-grid">
      {list.map((p) => (
        <figure key={p.id} className="photo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photoUrl(eventId, p.id)} alt={p.caption ?? "Event photo"} />
          {p.caption && <figcaption className="small">{p.caption}</figcaption>}
        </figure>
      ))}
    </div>
  );
}
