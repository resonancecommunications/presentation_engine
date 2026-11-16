"use client";

import { useCallback, useEffect, useState } from "react";
import type { ReadinessReport } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { CheckCircle2, RefreshCw, ShieldCheck, XCircle } from "lucide-react";

/** Pre-event readiness check: what blocks the start (errors) and what deserves a look (warnings). */
export function ReadinessPanel({ eventId, compact = false, onError }: { eventId: string; compact?: boolean; onError: (m: string) => void }) {
  const [report, setReport] = useState<ReadinessReport | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [showOk, setShowOk] = useState(false);

  const load = useCallback(async () => {
    try {
      setReport(await api<ReadinessReport>(`/api/events/${eventId}/readiness`));
    } catch (err) {
      onError(errorMessage(err));
    }
  }, [eventId, onError]);

  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), compact ? 30_000 : 10_000);
    return () => clearInterval(t);
  }, [load, compact]);

  async function verify() {
    setVerifying(true);
    try {
      const r = await api<{ requested: { name: string; connected: boolean }[] }>(`/api/events/${eventId}/readiness/verify`, { method: "POST" });
      const offline = r.requested.filter((d) => !d.connected).map((d) => d.name);
      if (offline.length) onError(`Requested. ${offline.join(", ")} will verify when it reconnects.`);
      setTimeout(() => void load(), 3000);
      setTimeout(() => void load(), 10000);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setTimeout(() => setVerifying(false), 3000);
    }
  }

  if (!report)
    return (
      <div className="card row muted small">
        <span className="spinner" /> Checking readiness…
      </div>
    );
  const problems = report.checks.filter((c) => c.level !== "ok");
  const shown = compact ? problems.slice(0, 4) : showOk ? report.checks : problems;

  return (
    <div className="card stack">
      <div className="card-head">
        <h3>
          <ShieldCheck className="card-title-icon" /> Readiness
        </h3>
        <span className="muted xsmall">Checked {fmtTime(report.checkedAt)}</span>
      </div>
      <div className={`ready-banner ${report.ready ? "yes" : "no"}`}>
        {report.ready ? <CheckCircle2 /> : <XCircle />}
        <span>
          {report.ready ? "Ready to start" : `Not ready: ${report.counts.error} issue${report.counts.error === 1 ? "" : "s"} to fix`}
          {report.counts.warning ? <span className="small"> · {report.counts.warning} warning{report.counts.warning === 1 ? "" : "s"}</span> : null}
        </span>
      </div>
      {shown.map((c) => (
        <div key={c.id} className="check-line">
          <span className={`lvl lvl-${c.level}`} />
          <div>
            <div>{c.title}</div>
            {c.detail && !compact && <div className="muted small">{c.detail}</div>}
          </div>
        </div>
      ))}
      {compact && problems.length > shown.length && <div className="muted small">+ {problems.length - shown.length} more on the Presentation page</div>}
      {!compact && (
        <div className="row">
          <button onClick={() => void load()}>
            <RefreshCw />
            Re-check
          </button>
          <button className="btn-primary" disabled={verifying} onClick={() => void verify()}>
            {verifying ? "Requested…" : "Sync & verify files on presentation computers"}
          </button>
          <button className="btn-ghost btn-sm" onClick={() => setShowOk((s) => !s)}>
            {showOk ? "Hide passed checks" : `Show passed checks (${report.counts.ok})`}
          </button>
        </div>
      )}
    </div>
  );
}
