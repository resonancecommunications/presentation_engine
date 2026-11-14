"use client";

import { useCallback, useEffect, useState } from "react";
import { applyTimer, FILE_CATEGORY_LABELS, formatTimer, timerRemainingMs, type Command, type TimelineSummary, type TimerState } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtDelta, fmtTime } from "@/lib/format";
import { presentCommand } from "@/lib/presenter";
import type { ChecklistRow, EventDeviceRow, EventRow, FileRow, ItemRow } from "@/lib/types";
import { ReadinessPanel } from "./ReadinessPanel";
import { syncEngine } from "@/lib/offline/sync";
import { RemarksEditor } from "@/components/RemarksEditor";
import { Timeline } from "./Timeline";

const AUTO_SHOW_KEY = "resonance.autoShowFirstFile";
const DEVICE_POLL_MS = 3000;

function loadPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function savePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

/**
 * Live dashboard: what runs now, what comes next, one-tap advance, remote
 * presentation control (relayed through the platform), timeline, readiness
 * and checklist at a glance.
 */
export function LivePanel({
  event,
  items,
  files,
  devices: initialDevices,
  checklist,
  timeline,
  now,
  readOnly,
  offline,
  onChanged,
  onError,
  onNavigate,
}: {
  event: EventRow;
  items: ItemRow[];
  files: FileRow[];
  devices: EventDeviceRow[];
  checklist: ChecklistRow[];
  timeline: TimelineSummary;
  now: number;
  readOnly: boolean;
  offline: boolean;
  onChanged: () => Promise<void>;
  onError: (m: string) => void;
  onNavigate: (tab: "program" | "presentation" | "checklist") => void;
}) {
  const [devices, setDevices] = useState(initialDevices);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [autoShow, setAutoShow] = useState(() => loadPref(AUTO_SHOW_KEY) !== "0");
  const [busy, setBusy] = useState<string | null>(null);
  const [holdMsg, setHoldMsg] = useState("");

  // Fresher device status than the workspace poll: "now showing" should feel live.
  const refreshDevices = useCallback(async () => {
    try {
      setDevices((await api<{ devices: EventDeviceRow[] }>(`/api/events/${event.id}/devices`)).devices);
    } catch {
      /* the workspace poll reports errors */
    }
  }, [event.id]);
  useEffect(() => {
    void refreshDevices();
    const t = setInterval(() => document.visibilityState === "visible" && void refreshDevices(), DEVICE_POLL_MS);
    return () => clearInterval(t);
  }, [refreshDevices]);

  const active = devices.filter((d) => !d.revokedAt);
  const device = active.find((d) => d.id === deviceId) ?? active.find((d) => d.relayConnected) ?? active[0] ?? null;
  const canPresent = !!device?.relayConnected && !readOnly && !offline;
  const fileById = new Map(files.map((f) => [f.id, f]));
  const current = items.find((i) => i.id === timeline.currentItemId) ?? null;
  const next = items.find((i) => i.id === timeline.nextItemId) ?? null;
  const tCurrent = timeline.items.find((t) => t.id === current?.id);
  const tNext = timeline.items.find((t) => t.id === next?.id);
  const showing = device?.lastStatus?.current ?? null;
  const holding = device?.lastStatus?.holding?.active ?? false;

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(null);
      void refreshDevices();
    }
  }

  const send = (key: string, command: Command) => run(key, () => presentCommand(event.id, device!.id, command));

  const show = (item: ItemRow | null, f: FileRow) =>
    send(`show:${f.id}`, {
      type: "OPEN_FILE",
      eventId: event.id,
      fileId: f.id,
      itemId: item?.id,
      autoplay: f.category === "video" || f.category === "audio",
    });

  async function startItem(item: ItemRow) {
    await run(`start:${item.id}`, async () => {
      // Offline-capable: recorded with the tap time; the dashboard updates immediately.
      await syncEngine.submit({ kind: "item.status", eventId: event.id, itemId: item.id, status: "in_progress" });
      const first = item.fileIds.map((id) => fileById.get(id)).find(Boolean);
      if (autoShow && canPresent && first) {
        await presentCommand(event.id, device!.id, {
          type: "OPEN_FILE",
          eventId: event.id,
          fileId: first.id,
          itemId: item.id,
          autoplay: first.category === "video" || first.category === "audio",
        });
      }
    });
  }

  async function completeCurrent() {
    if (!current) return;
    await run("complete", () => syncEngine.submit({ kind: "item.status", eventId: event.id, itemId: current.id, status: "completed" }));
  }

  const fileButtons = (item: ItemRow) => {
    const list = item.fileIds.map((id) => fileById.get(id)).filter((f): f is FileRow => !!f);
    if (!list.length) return <div className="muted small">No files for this item.</div>;
    return (
      <div className="row" style={{ gap: 6 }}>
        {list.map((f) => {
          const onScreen = showing?.fileId ? showing.fileId === f.id : showing?.name === f.displayName;
          return (
            <button
              key={f.id}
              className={`btn-sm ${onScreen ? "btn-ok" : ""}`}
              disabled={!canPresent || busy !== null}
              title={canPresent ? `Show on ${device?.name}` : "Presentation computer not connected to the platform"}
              onClick={() => show(item, f)}
            >
              {onScreen ? "● " : "▶ "}
              {f.displayName}
              <span className="muted small"> · {FILE_CATEGORY_LABELS[f.category]}</span>
            </button>
          );
        })}
      </div>
    );
  };

  const doneCount = checklist.filter((c) => c.done).length;
  const nextChecks = checklist.filter((c) => !c.done).slice(0, 3);

  const notReady = event.status === "draft" || event.status === "in_preparation";

  return (
    <div className="stack">
      {notReady && (
        <div className="notice" role="alert" data-testid="not-ready-warning">
          <strong>This event is not marked Ready</strong> (status: {event.status === "draft" ? "Draft" : "In preparation"}).
          {current
            ? " Program items are running, but the event is not Live."
            : " Starting a program item will not take the event Live."}{" "}
          Use {event.status === "draft" ? "“Start preparation”, then “Mark ready”" : "“Mark ready”"} at the top of the page before the event
          begins.
        </div>
      )}
    <div className="live-grid">
      <div className="stack">
        {/* current item */}
        <div className="card stack" style={{ gap: 10, borderColor: current ? "var(--live)" : undefined }}>
          <div className="spread">
            <span className="muted small">NOW</span>
            {tCurrent && (
              <span className={`small mono ${tCurrent.isOverrunning ? "late" : ""}`}>
                Started {fmtTime(current?.actualStart)} {tCurrent.startVarianceMinutes ? `(${fmtDelta(tCurrent.startVarianceMinutes)})` : ""} ·{" "}
                {tCurrent.isOverrunning ? "overrunning" : `ends ~${fmtTime(tCurrent.projectedEnd)}`}
              </span>
            )}
          </div>
          {current ? (
            <>
              <h2 style={{ margin: 0 }}>{current.title}</h2>
              {fileButtons(current)}
              {!readOnly && <RemarksEditor eventId={event.id} itemId={current.id} value={current.remarks} label="Remarks" onError={onError} />}
            </>
          ) : (
            <div className="muted">{next ? "Nothing running yet." : "Program finished."}</div>
          )}
          {!readOnly && (
            <div className="stack" style={{ gap: 6 }}>
              {next ? (
                <button className="btn-primary big-btn" disabled={busy !== null} onClick={() => void startItem(next)}>
                  {current ? "✓ Complete & start next: " : "▶ Start: "}
                  {next.title}
                </button>
              ) : (
                current && (
                  <button className="btn-ok big-btn" disabled={busy !== null} onClick={() => void completeCurrent()}>
                    ✓ Complete “{current.title}”
                  </button>
                )
              )}
              <label className="row small" style={{ flexDirection: "row", gap: 8 }}>
                <input
                  type="checkbox"
                  style={{ width: 20, height: 20, minHeight: 0 }}
                  checked={autoShow}
                  onChange={(e) => {
                    setAutoShow(e.target.checked);
                    savePref(AUTO_SHOW_KEY, e.target.checked ? "1" : "0");
                  }}
                />
                Show the item&apos;s first file on screen when starting it
              </label>
            </div>
          )}
        </div>

        {/* next item */}
        {next && (
          <div className="card stack" style={{ gap: 8 }}>
            <div className="spread">
              <span className="muted small">NEXT</span>
              {tNext && (
                <span className={`small mono ${tNext.projectedDelayMinutes ? "late" : ""}`}>
                  {fmtTime(tNext.projectedStart)} {tNext.projectedDelayMinutes ? `(${fmtDelta(tNext.projectedDelayMinutes)})` : ""}
                </span>
              )}
            </div>
            <h3 style={{ margin: 0 }}>{next.title}</h3>
            {fileButtons(next)}
          </div>
        )}

        <div className="card">
          <div className="spread" style={{ marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>Timeline</h3>
            <button className="btn-sm btn-ghost" onClick={() => onNavigate("program")}>
              Edit program
            </button>
          </div>
          <Timeline items={items} timeline={timeline} now={now} onSelect={() => onNavigate("program")} />
        </div>
      </div>

      <div className="stack">
        {/* presenter */}
        <div className={`card stack ${holding ? "holding-on" : ""}`} style={{ gap: 10 }}>
          <div className="spread">
            <h3 style={{ margin: 0 }}>Presentation</h3>
            {active.length > 1 && (
              <select value={device?.id ?? ""} onChange={(e) => setDeviceId(e.target.value)} aria-label="Presentation computer">
                {active.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {!device ? (
            <div className="muted small">
              No presentation computer assigned.{" "}
              <button className="btn-sm btn-ghost" onClick={() => onNavigate("presentation")}>
                Assign one
              </button>
            </div>
          ) : (
            <>
              <div className="small">
                <span className={`badge ${device.relayConnected ? "s-completed" : device.online ? "s-delayed" : "s-pending"}`}>
                  {device.relayConnected ? "Connected" : device.online ? "Online (no remote control)" : "Offline"}
                </span>{" "}
                {device.name}
              </div>
              <div>
                <div className="muted small">On screen</div>
                <div className="item-title">
                  {holding
                    ? `Holding screen${device.lastStatus?.holding?.message ? ` — “${device.lastStatus.holding.message}”` : ""}`
                    : showing
                      ? `${showing.name}${showing.pageCount ? ` · ${showing.page}/${showing.pageCount}` : ""}${showing.category === "video" || showing.category === "audio" ? ` · ${showing.playback}` : ""}`
                      : device.lastStatus?.display?.connected
                        ? "Event screen (nothing open)"
                        : "Display not running"}
                </div>
              </div>
              {canPresent ? (
                <>
                  <Transport
                    category={showing?.category ?? null}
                    playing={showing?.playback === "playing"}
                    disabled={busy !== null}
                    send={(key, command) => void send(key, command)}
                  />
                  {holding ? (
                    <button className="btn-ok big-btn" disabled={busy !== null} onClick={() => send("return", { type: "RETURN_TO_EVENT" })}>
                      Return to event
                    </button>
                  ) : (
                    <div className="stack" style={{ gap: 6 }}>
                      <input value={holdMsg} maxLength={200} placeholder="Holding message (optional)" onChange={(e) => setHoldMsg(e.target.value)} />
                      <button
                        className="big-btn"
                        style={{ background: "var(--danger)", borderColor: "var(--danger)", color: "#fff" }}
                        disabled={busy !== null}
                        onClick={() => send("hold", { type: "SHOW_HOLDING_SCREEN", message: holdMsg.trim() || undefined })}
                      >
                        SHOW HOLDING SCREEN
                      </button>
                    </div>
                  )}
                  {device.lastStatus?.timer && (
                    <StageTimer timer={device.lastStatus.timer} disabled={busy !== null} send={(key, command) => send(key, command)} />
                  )}
                </>
              ) : (
                <div className="notice small">
                  Remote control through the platform is unavailable right now. Use live control on the venue network:
                  <div className="row" style={{ marginTop: 6 }}>
                    {(device.controlUrls ?? []).map((u) => (
                      <a key={u} className="btn btn-sm" href={u} target="_blank" rel="noreferrer">
                        Open live control · {new URL(u).host}
                      </a>
                    ))}
                    {!device.controlUrls?.length && <span>(address shown on the presentation computer)</span>}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {!offline && <ReadinessPanel eventId={event.id} compact onError={onError} />}

        <div className="card stack" style={{ gap: 8 }}>
          <div className="spread">
            <h3 style={{ margin: 0 }}>Checklist</h3>
            <button className="btn-sm btn-ghost" onClick={() => onNavigate("checklist")}>
              Open
            </button>
          </div>
          {checklist.length ? (
            <>
              <div className="progress">
                <div style={{ width: `${(doneCount / checklist.length) * 100}%`, background: "color-mix(in srgb, var(--ok) 55%, transparent)" }} />
                <span className="small">
                  {doneCount}/{checklist.length} done
                </span>
              </div>
              {nextChecks.map((c) => (
                <div key={c.id} className="small muted">
                  ☐ {c.title}
                </div>
              ))}
            </>
          ) : (
            <span className="muted small">No checklist yet.</span>
          )}
        </div>
      </div>
    </div>
    </div>
  );
}

/**
 * Stage countdown timer on the presentation computer. Status arrives with the
 * receiver's heartbeat a few seconds after a change, so each command is also
 * applied locally until the next report catches up.
 */
function StageTimer({ timer, disabled, send }: { timer: TimerState; disabled: boolean; send: (key: string, command: Command) => Promise<unknown> }) {
  const [, setTick] = useState(0);
  const [override, setOverride] = useState<{ timer: TimerState; until: number } | null>(null);
  const [minutes, setMinutes] = useState("");
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);
  // Drop the local guess once the receiver reports a different timer (polls repeat unchanged reports).
  const reported = JSON.stringify(timer);
  useEffect(() => setOverride(null), [reported]);
  const t = override && override.until > Date.now() ? override.timer : timer;
  const ms = timerRemainingMs(t, Date.now());
  const customMinutes = Number(minutes.replace(",", "."));
  const run = (action: Extract<Command, { type: "TIMER" }>["action"], extra: { seconds?: number; style?: TimerState["style"] } = {}) => {
    void send(`timer:${action}`, { type: "TIMER", action, ...extra }).then(() => {
      const next = applyTimer(t, { action, ...extra }, Date.now());
      if (typeof next !== "string") setOverride({ timer: next, until: Date.now() + 8000 });
    });
  };
  return (
    <div className="stack" style={{ gap: 6, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
      <div className="spread">
        <span className="muted small">Stage timer{t.label ? ` · ${t.label}` : ""}</span>
        <span className={`badge ${t.visible ? "s-in_progress" : "s-pending"}`}>{t.visible ? "On the projector" : "Hidden"}</span>
      </div>
      <div className="spread" style={{ alignItems: "baseline" }}>
        <span style={{ fontSize: 34, fontWeight: 700, fontVariantNumeric: "tabular-nums", color: ms <= -1000 ? "var(--danger)" : ms <= 60_000 ? "var(--warn)" : undefined }}>
          {formatTimer(ms)}
        </span>
        <span className="muted small">{t.running ? (ms <= -1000 ? "Over time" : "Running") : "Stopped"}</span>
      </div>
      <div className="row">
        {t.running ? (
          <button className="btn-sm" disabled={disabled} onClick={() => run("PAUSE")}>⏸ Pause</button>
        ) : (
          <button className="btn-sm btn-primary" disabled={disabled} onClick={() => run("START")}>▶ Start</button>
        )}
        <button className="btn-sm" disabled={disabled} onClick={() => run("RESET")}>↺ Reset</button>
        <button className="btn-sm" disabled={disabled} onClick={() => run("ADJUST", { seconds: -60 })}>−1 min</button>
        <button className="btn-sm" disabled={disabled} onClick={() => run("ADJUST", { seconds: 60 })}>+1 min</button>
      </div>
      <div className="row">
        {[5, 10, 15, 30].map((m) => (
          <button key={m} className="btn-sm" disabled={disabled} onClick={() => run("SET", { seconds: m * 60 })}>
            {m} min
          </button>
        ))}
        <span className="row" style={{ flexWrap: "nowrap", gap: 6 }}>
          <input value={minutes} inputMode="decimal" placeholder="Min" aria-label="Timer length in minutes" style={{ width: 64 }} onChange={(e) => setMinutes(e.target.value)} />
          <button
            className="btn-sm"
            disabled={disabled || !(customMinutes > 0)}
            onClick={() => {
              run("SET", { seconds: Math.min(24 * 3600, Math.max(1, Math.round(customMinutes * 60))) });
              setMinutes("");
            }}
          >
            Set
          </button>
        </span>
      </div>
      <div className="row">
        {t.visible ? (
          <button className="btn-sm" disabled={disabled} onClick={() => run("HIDE")}>Hide from projector</button>
        ) : (
          <button className="btn-sm btn-ok" disabled={disabled} onClick={() => run("SHOW")}>Show on projector</button>
        )}
        <select value={t.style} disabled={disabled} aria-label="Timer style" onChange={(e) => run("UPDATE", { style: e.target.value as TimerState["style"] })}>
          <option value="corner">Corner</option>
          <option value="full">Full screen</option>
        </select>
      </div>
    </div>
  );
}

/** Controls that make sense for what is on screen. */
function Transport({
  category,
  playing,
  disabled,
  send,
}: {
  category: string | null;
  playing: boolean;
  disabled: boolean;
  send: (key: string, command: Command) => void;
}) {
  const b = (key: string, label: string, command: Command, cls = "") => (
    <button key={key} className={cls} disabled={disabled} onClick={() => send(key, command)}>
      {label}
    </button>
  );
  const buttons: React.ReactNode[] = [];
  if (category === "video" || category === "audio") {
    buttons.push(
      b("prev", "⏮ −10 s", { type: "PREVIOUS" }),
      playing ? b("pause", "⏸ Pause", { type: "PAUSE" }, "btn-primary") : b("play", "▶ Play", { type: "PLAY" }, "btn-primary"),
      b("stop", "⏹ Stop", { type: "STOP" }),
      b("next", "+10 s ⏭", { type: "NEXT" }),
    );
  } else if (category === "image") {
    buttons.push(
      b("prev", "◀ Prev", { type: "PREVIOUS" }),
      b("next", "Next ▶", { type: "NEXT" }, "btn-primary"),
      playing ? b("pause", "⏸ Slideshow", { type: "PAUSE" }) : b("play", "▶ Slideshow", { type: "PLAY" }),
    );
  } else if (category === "web_content") {
    buttons.push(b("prev", "◀ Back / up", { type: "PREVIOUS" }), b("next", "Next / down ▶", { type: "NEXT" }, "btn-primary"), b("reload", "⟲ Reload", { type: "STOP" }));
  } else if (category) {
    // presentations and PDFs
    buttons.push(b("prev", "◀ Prev", { type: "PREVIOUS" }), b("next", "Next ▶", { type: "NEXT" }, "btn-primary"));
  }
  if (category) buttons.push(b("close", "✕ Close", { type: "CLOSE_FILE" }));
  if (!buttons.length) return <div className="muted small">Choose a file above to show it on screen.</div>;
  return (
    <div className="row" style={{ gap: 6 }}>
      {buttons}
    </div>
  );
}
