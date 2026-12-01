"use client";

import { useCallback, useEffect, useState } from "react";
import { TopbarActions } from "@/components/AppShell";
import type { ReadinessReport } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { CheckCircle2, Eye, EyeOff, HardDriveDownload, RefreshCw, ShieldCheck, XCircle } from "lucide-react";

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
      {!compact && (
        <TopbarActions>
          <button className="btn-primary" disabled={verifying} onClick={() => void verify()} title="Ask the presentation computers to sync and verify this event's files">
            <HardDriveDownload />
            {verifying ? "Requested…" : "Sync & Verify Files"}
          </button>
        </TopbarActions>
      )}
      <div className="card-head">
        <div className="stack-sm" style={{ gap: 2 }}>
          <h3>
            <ShieldCheck className="card-title-icon" /> Readiness
          </h3>
          <span className="muted xsmall readiness-checked">Last checked {fmtTime(report.checkedAt)}</span>
        </div>
        <div className="row-nowrap" style={{ gap: 6 }}>
          {!compact && (
            <>
              <button className="btn-ghost btn-sm" onClick={() => setShowOk((s) => !s)} aria-pressed={showOk}>
                {showOk ? <EyeOff /> : <Eye />}
                {showOk ? "Hide Passed Checks" : `Show Passed Checks (${report.counts.ok})`}
              </button>
              <button className="btn-sm" onClick={() => void load()}>
                <RefreshCw />
                Re-check
              </button>
            </>
          )}
        </div>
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
      {compact && problems.length > shown.length && <div className="muted small">+ {problems.length - shown.length} more on the Live page</div>}
    </div>
  );
}
