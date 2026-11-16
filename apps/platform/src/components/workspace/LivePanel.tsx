"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowDownRight,
  ArrowUpLeft,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  ListChecks,
  Monitor,
  Pause,
  Play,
  Rewind,
  FastForward,
  RotateCcw,
  RotateCw,
  Square,
  SquareStack,
  Timer as TimerIcon,
  Undo2,
  X,
  ExternalLink,
  Circle,
} from "lucide-react";
import { applyTimer, FILE_CATEGORY_LABELS, formatTimer, TIMER_CORNERS, timerRemainingMs, type Command, type FileCategory, type TimerCorner, type TimelineSummary, type TimerState } from "@resonance/shared";
import { api, errorMessage } from "@/lib/api";
import { fmtDelta, fmtTime } from "@/lib/format";
import { presentCommand } from "@/lib/presenter";
import type { ChecklistRow, EventDeviceRow, EventRow, FileRow, ItemRow } from "@/lib/types";
import { ReadinessPanel } from "./ReadinessPanel";
import { syncEngine } from "@/lib/offline/sync";
import { RemarksEditor } from "@/components/RemarksEditor";
import { Timeline } from "./Timeline";
import { FileIcon } from "@/components/fileIcons";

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
  const [screenId, setScreenId] = useState<string | null>(null);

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
  // Several screens: the chosen one (each shows its own content); otherwise the single-screen fields.
  const screens = device?.lastStatus?.screens ?? [];
  const multi = screens.length > 1;
  const scr = multi ? (screens.find((x) => x.id === screenId) ?? screens.find((x) => x.connected) ?? screens[0]!) : null;
  const showing = scr ? scr.current : (device?.lastStatus?.current ?? null);
  const holdingState = scr ? scr.holding : device?.lastStatus?.holding;
  const holding = holdingState?.active ?? false;
  const screenConnected = scr ? scr.connected : !!device?.lastStatus?.display?.connected;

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

  /** Commands go to the chosen screen when the computer has several. */
  const toScreen = (command: Command): Command => (scr && !command.screen ? { ...command, screen: scr.id } : command);
  const send = (key: string, command: Command) => run(key, () => presentCommand(event.id, device!.id, toScreen(command)));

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
        await presentCommand(
          event.id,
          device!.id,
          toScreen({ type: "OPEN_FILE", eventId: event.id, fileId: first.id, itemId: item.id, autoplay: first.category === "video" || first.category === "audio" }),
        );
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
      <div className="file-btns">
        {list.map((f) => {
          const onScreen = showing?.fileId ? showing.fileId === f.id : showing?.name === f.displayName;
          return (
            <button
              key={f.id}
              className={`file-btn ${onScreen ? "on-screen" : ""}`}
              disabled={!canPresent || busy !== null}
              title={canPresent ? `Show on ${device?.name}` : "Presentation computer not connected to the platform"}
              onClick={() => show(item, f)}
            >
              <span className="ficon">{onScreen ? <Monitor /> : <FileIcon category={f.category} />}</span>
              <span className="fname">
                <strong className="truncate">{f.displayName}</strong>
                <span>{onScreen ? "On screen" : FILE_CATEGORY_LABELS[f.category]}</span>
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  const doneCount = checklist.filter((c) => c.done).length;
  const nextChecks = checklist.filter((c) => !c.done).slice(0, 3);

  const notReady = event.status === "draft" || event.status === "in_preparation";

  const timer = device?.lastStatus?.timer;
  const screenText = holding
    ? `Holding screen${holdingState?.message ? ` — “${holdingState.message}”` : ""}`
    : (scr ?? screens[0])?.transitioning
      ? `Transition playing…${showing ? ` then ${showing.name}` : ""}`
      : showing
      ? `${showing.name}${showing.pageCount ? ` · ${showing.page}/${showing.pageCount}` : ""}${showing.category === "video" || showing.category === "audio" ? ` · ${showing.playback}` : ""}`
      : screenConnected
        ? "Event screen (nothing open)"
        : "Display not running";

  return (
    <div className="stack-lg">
      {notReady && (
        <div className="notice" role="alert" data-testid="not-ready-warning">
          <AlertTriangle />
          <span>
            <strong>This event is not marked Ready</strong> (status: {event.status === "draft" ? "Draft" : "In preparation"}).
            {current ? " Program items are running, but the event is not Live." : " Starting a program item will not take the event Live."} Use{" "}
            {event.status === "draft" ? "“Start preparation”, then “Mark ready”" : "“Mark ready”"} at the top of the page before the event begins.
          </span>
        </div>
      )}
      <div className="live-grid">
        <div className="col">
          {/* current item */}
          <div className={`card now-card stack ${current ? "running" : ""}`}>
            <div className="spread">
              <span className={`badge ${current ? "badge-live" : "no-dot"}`}>Now</span>
              {tCurrent && (
                <span className={`timing mono ${tCurrent.isOverrunning ? "late" : ""}`}>
                  <span>
                    <Clock />
                    Started {fmtTime(current?.actualStart)}
                    {tCurrent.startVarianceMinutes ? ` (${fmtDelta(tCurrent.startVarianceMinutes)})` : ""}
                  </span>
                  <span>{tCurrent.isOverrunning ? "Overrunning" : `ends ~${fmtTime(tCurrent.projectedEnd)}`}</span>
                </span>
              )}
            </div>
            {current ? (
              <>
                <h2>{current.title}</h2>
                {fileButtons(current)}
                {!readOnly && <RemarksEditor eventId={event.id} itemId={current.id} value={current.remarks} label="Remarks" onError={onError} />}
              </>
            ) : (
              <div className="muted">{next ? "Nothing is running yet." : "The program has finished."}</div>
            )}
            {!readOnly && (
              <div className="stack-sm">
                {next ? (
                  <button className="btn-primary btn-lg btn-block" disabled={busy !== null} onClick={() => void startItem(next)}>
                    {current ? <Check /> : <Play />}
                    {current ? "Complete & start next: " : "Start: "}
                    {next.title}
                  </button>
                ) : (
                  current && (
                    <button className="btn-ok btn-lg btn-block" disabled={busy !== null} onClick={() => void completeCurrent()}>
                      <Check />
                      Complete “{current.title}”
                    </button>
                  )
                )}
                <label className="check-label small">
                  <input
                    type="checkbox"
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
            <div className="card stack">
              <div className="spread">
                <span className="badge badge-info">Next</span>
                {tNext && (
                  <span className={`timing mono ${tNext.projectedDelayMinutes ? "late" : ""}`}>
                    <span>
                      <Clock />
                      {fmtTime(tNext.projectedStart)}
                      {tNext.projectedDelayMinutes ? ` (${fmtDelta(tNext.projectedDelayMinutes)})` : ""}
                    </span>
                  </span>
                )}
              </div>
              <h3>{next.title}</h3>
              {fileButtons(next)}
            </div>
          )}

          <div className="card stack">
            <div className="card-head">
              <h3>Timeline</h3>
              <button className="btn-sm btn-ghost" onClick={() => onNavigate("program")}>
                Edit program
                <ChevronRight />
              </button>
            </div>
            <Timeline items={items} timeline={timeline} now={now} onSelect={() => onNavigate("program")} />
          </div>
        </div>

        <div className="col">
          {/* presentation screen */}
          <div className="card stack">
            <div className="card-head">
              <h3>
                <Monitor className="card-title-icon" /> Screen
              </h3>
              {active.length > 1 ? (
                <select style={{ width: "auto", minHeight: 34 }} value={device?.id ?? ""} onChange={(e) => setDeviceId(e.target.value)} aria-label="Presentation computer">
                  {active.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              ) : device ? (
                <span className="muted small truncate">{device.name}</span>
              ) : null}
            </div>
            {multi && (
              <div className="seg screen-switch" role="group" aria-label="Screen">
                {screens.map((x) => (
                  <button key={x.id} aria-pressed={x.id === scr?.id} onClick={() => setScreenId(x.id)}>
                    <span className={`dot ${x.connected ? (x.holding.active ? "off" : "on") : ""}`} />
                    {x.number} · {x.label}
                  </button>
                ))}
              </div>
            )}
            {!device ? (
              <div className="empty" style={{ padding: "20px 10px" }}>
                <Monitor />
                <span>No presentation computer is assigned.</span>
                <button className="btn-sm" onClick={() => onNavigate("presentation")}>
                  Assign one
                </button>
              </div>
            ) : (
              <>
                <div className={`monitor ${!device.online ? "off" : holding ? "holding" : !screenConnected ? "off" : ""}`}>
                  <span className="tag">
                    <span className={`dot ${device.relayConnected ? "on" : device.online ? "warn" : "off"}`} />
                    {holding ? "Holding" : device.relayConnected ? "Live" : device.online ? "No remote" : "Offline"}
                  </span>
                  {timer && (timer.screens && scr ? timer.screens.includes(scr.id) : timer.visible) && <span className="monitor-timer">{formatTimer(timerRemainingMs(timer, Date.now()))}</span>}
                  <div className="item-title">{screenText}</div>
                  {!device.online ? (
                    <div className="sub">Last known · the computer is offline</div>
                  ) : (
                    showing && !holding && <div className="sub">{FILE_CATEGORY_LABELS[showing.category as FileCategory] ?? showing.category}</div>
                  )}
                </div>
                <div className="spread small">
                  <span className={`badge ${device.relayConnected ? "badge-ok" : device.online ? "badge-warn" : "s-pending"}`}>
                    {device.relayConnected ? "Connected" : device.online ? "Online (no remote control)" : "Offline"}
                  </span>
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
                      <button className="btn-ok btn-lg btn-block" disabled={busy !== null} onClick={() => send("return", { type: "RETURN_TO_EVENT" })}>
                        <Undo2 />
                        Return to event
                      </button>
                    ) : (
                      <div className="holding-row">
                        <input value={holdMsg} maxLength={200} placeholder="Holding message (optional)" onChange={(e) => setHoldMsg(e.target.value)} />
                        <button
                          className="btn-danger"
                          disabled={busy !== null}
                          onClick={() => send("hold", { type: "SHOW_HOLDING_SCREEN", message: holdMsg.trim() || undefined })}
                        >
                          <SquareStack />
                          Show holding screen
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="notice">
                    <AlertTriangle />
                    <div className="alert-body stack-sm">
                      <span>Remote control through the platform is unavailable right now. Use live control on the venue network.</span>
                      <div className="row">
                        {(device.controlUrls ?? []).map((u) => (
                          <a key={u} className="btn btn-sm" href={u} target="_blank" rel="noreferrer">
                            <ExternalLink />
                            Open live control · {new URL(u).host}
                          </a>
                        ))}
                        {!device.controlUrls?.length && <span>(address shown on the presentation computer)</span>}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {canPresent && timer && (
            <StageTimer timer={timer} screen={scr ? { id: scr.id, label: scr.label } : null} screens={screens} disabled={busy !== null} send={(key, command) => send(key, command)} />
          )}

          {!offline && <ReadinessPanel eventId={event.id} compact onError={onError} />}

          <div className="card stack">
            <div className="card-head">
              <h3>
                <ListChecks className="card-title-icon" /> Checklist
              </h3>
              <button className="btn-sm btn-ghost" onClick={() => onNavigate("checklist")}>
                Open
                <ChevronRight />
              </button>
            </div>
            {checklist.length ? (
              <>
                <div className="spread small">
                  <span className="text-2">
                    {doneCount} of {checklist.length} done
                  </span>
                  <span className="muted">{Math.round((doneCount / checklist.length) * 100)}%</span>
                </div>
                <div className="progress ok">
                  <div style={{ width: `${(doneCount / checklist.length) * 100}%` }} />
                </div>
                {nextChecks.map((c) => (
                  <div key={c.id} className="check-preview">
                    <Circle />
                    {c.title}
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
function StageTimer({
  timer,
  screen,
  screens,
  disabled,
  send,
}: {
  timer: TimerState;
  /** The chosen screen when the computer has several (Show / Hide apply to it). */
  screen: { id: string; label: string } | null;
  screens: { id: string; label: string }[];
  disabled: boolean;
  send: (key: string, command: Command) => Promise<unknown>;
}) {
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
  const shownHere = screen && t.screens ? t.screens.includes(screen.id) : t.visible;
  const shownOn = screens.filter((x) => t.screens?.includes(x.id)).map((x) => x.label);
  const run = (action: Extract<Command, { type: "TIMER" }>["action"], extra: { seconds?: number; style?: TimerState["style"]; corner?: TimerCorner } = {}) => {
    void send(`timer:${action}`, { type: "TIMER", action, ...extra }).then(() => {
      const next = applyTimer(t, { action, ...extra, ...(screen ? { screen: screen.id } : {}) }, Date.now());
      if (typeof next !== "string") setOverride({ timer: next, until: Date.now() + 8000 });
    });
  };
  return (
    <div className="card stack">
      <div className="card-head">
        <h3>
          <TimerIcon className="card-title-icon" /> Stage timer
        </h3>
        <span className={`badge ${t.visible ? "badge-live" : "no-dot"}`}>{!t.visible ? "Hidden" : screen && shownOn.length ? `On ${shownOn.join(", ")}` : "On the projector"}</span>
      </div>
      <div className="spread" style={{ alignItems: "flex-end" }}>
        <div>
          {t.label && <div className="muted small">{t.label}</div>}
          <div className={`timer-digits ${ms <= -1000 ? "over" : ms <= 60_000 ? "ending" : ""}`}>{formatTimer(ms)}</div>
        </div>
        <span className="muted small">{t.running ? (ms <= -1000 ? "Over time" : "Running") : "Stopped"}</span>
      </div>
      <div className="grid-4">
        {t.running ? (
          <button disabled={disabled} onClick={() => run("PAUSE")}>
            <Pause /> Pause
          </button>
        ) : (
          <button className="btn-primary" disabled={disabled} onClick={() => run("START")}>
            <Play /> Start
          </button>
        )}
        <button disabled={disabled} onClick={() => run("RESET")}>
          <RotateCcw /> Reset
        </button>
        <button disabled={disabled} onClick={() => run("ADJUST", { seconds: -60 })}>
          −1 min
        </button>
        <button disabled={disabled} onClick={() => run("ADJUST", { seconds: 60 })}>
          +1 min
        </button>
      </div>
      <div className="chips-row">
        {[5, 10, 15, 30].map((m) => (
          <button key={m} className={`btn-sm ${t.durationSeconds === m * 60 ? "is-active" : ""}`} disabled={disabled} onClick={() => run("SET", { seconds: m * 60 })}>
            {m} min
          </button>
        ))}
        <input className="min-input" value={minutes} inputMode="decimal" placeholder="Min" aria-label="Timer length in minutes" onChange={(e) => setMinutes(e.target.value)} />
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
      </div>
      <div className="spread">
        {shownHere ? (
          <button disabled={disabled} onClick={() => run("HIDE")}>
            <EyeOff /> {screen ? `Hide from ${screen.label}` : "Hide from projector"}
          </button>
        ) : (
          <button className="btn-dark" disabled={disabled} onClick={() => run("SHOW")}>
            <Eye /> {screen ? `Show on ${screen.label}` : "Show on projector"}
          </button>
        )}
        <div className="row">
        {t.style === "corner" && (
          <div className="corner-pick" role="group" aria-label="Timer corner">
            {TIMER_CORNERS.map((c) => {
              const Icon = { "top-left": ArrowUpLeft, "top-right": ArrowUpRight, "bottom-left": ArrowDownLeft, "bottom-right": ArrowDownRight }[c];
              return (
                <button key={c} aria-pressed={(t.corner ?? "top-right") === c} aria-label={c.replace("-", " ")} title={c.replace("-", " ")} disabled={disabled} onClick={() => run("UPDATE", { corner: c })}>
                  <Icon />
                </button>
              );
            })}
          </div>
        )}
        <div className="seg" role="group" aria-label="Timer style">
          {(["corner", "full"] as const).map((style) => (
            <button key={style} aria-pressed={t.style === style} disabled={disabled} onClick={() => run("UPDATE", { style })}>
              {style === "corner" ? "Corner" : "Full screen"}
            </button>
          ))}
        </div>
        </div>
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
  const b = (key: string, label: string, icon: React.ReactNode, command: Command, cls = "", iconAfter = false) => (
    <button key={key} className={cls} disabled={disabled} onClick={() => send(key, command)}>
      {!iconAfter && icon}
      {label}
      {iconAfter && icon}
    </button>
  );
  const buttons: React.ReactNode[] = [];
  if (category === "video" || category === "audio") {
    buttons.push(
      b("prev", "10 s", <Rewind />, { type: "PREVIOUS" }),
      playing ? b("pause", "Pause", <Pause />, { type: "PAUSE" }, "btn-primary") : b("play", "Play", <Play />, { type: "PLAY" }, "btn-primary"),
      b("stop", "Stop", <Square />, { type: "STOP" }),
      b("next", "10 s", <FastForward />, { type: "NEXT" }, "", true),
    );
  } else if (category === "image") {
    buttons.push(
      b("prev", "Prev", <ChevronLeft />, { type: "PREVIOUS" }),
      b("next", "Next", <ChevronRight />, { type: "NEXT" }, "btn-primary", true),
      playing ? b("pause", "Slideshow", <Pause />, { type: "PAUSE" }) : b("play", "Slideshow", <Play />, { type: "PLAY" }),
    );
  } else if (category === "web_content") {
    buttons.push(
      b("prev", "Back / up", <ChevronLeft />, { type: "PREVIOUS" }),
      b("next", "Next / down", <ChevronRight />, { type: "NEXT" }, "btn-primary", true),
      b("reload", "Reload", <RotateCw />, { type: "STOP" }),
    );
  } else if (category) {
    // presentations and PDFs
    buttons.push(b("prev", "Prev", <ChevronLeft />, { type: "PREVIOUS" }), b("next", "Next", <ChevronRight />, { type: "NEXT" }, "btn-primary", true));
  }
  if (category) buttons.push(b("close", "Close", <X />, { type: "CLOSE_FILE" }, "btn-ghost"));
  if (!buttons.length) return <div className="muted small">Choose a file to show it on screen.</div>;
  return <div className="transport">{buttons}</div>;
}
