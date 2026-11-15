/**
 * Stage countdown timer.
 *
 * The receiver owns the timer state so it keeps running while hidden, while
 * the display window reloads, and no matter which controller (tablet,
 * operator console, platform) changes it. A running timer is stored as the
 * receiver-clock time it reaches zero; displays and controllers compute the
 * remaining time locally, so nothing has to be broadcast every second.
 * After zero it keeps counting as overtime (negative remaining time).
 */

export const TIMER_ACTIONS = ["SET", "START", "PAUSE", "RESET", "ADJUST", "SHOW", "HIDE", "UPDATE"] as const;
export type TimerAction = (typeof TIMER_ACTIONS)[number];
export const TIMER_STYLES = ["corner", "full"] as const;
export type TimerStyle = (typeof TIMER_STYLES)[number];
/** Where the corner-style timer sits on the screen. */
export const TIMER_CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
export type TimerCorner = (typeof TIMER_CORNERS)[number];

export const TIMER_MAX_SECONDS = 24 * 3600;
export const TIMER_LABEL_MAX = 80;

export interface TimerState {
  durationSeconds: number;
  /** Remaining time while stopped (ms; negative = overtime). */
  remainingMs: number;
  /** Receiver-clock epoch ms at which a running timer reaches zero. */
  endsAt: number | null;
  running: boolean;
  /** Shown on at least one screen (= screens is not empty). */
  visible: boolean;
  /** Screens the timer is shown on (screen ids; see ScreenState). */
  screens: string[];
  /** corner: small, over the content · full: fills the screen. */
  style: TimerStyle;
  /** Corner used by the corner style. */
  corner: TimerCorner;
  /** Optional text above the digits (speaker, session…). */
  label: string | null;
}

export interface TimerCommand {
  action: TimerAction;
  /** SET: duration · ADJUST: seconds to add (negative to subtract). */
  seconds?: number;
  label?: string;
  style?: TimerStyle;
  corner?: TimerCorner;
  /** SHOW / HIDE: the screen (default: the main screen). */
  screen?: string;
}

/** Screen id used when only one screen exists (plain-browser display). */
export const MAIN_SCREEN = "main";

export const initialTimer = (): TimerState => ({
  durationSeconds: 300,
  remainingMs: 300_000,
  endsAt: null,
  running: false,
  visible: false,
  screens: [],
  style: "corner",
  corner: "top-right",
  label: null,
});

export function timerRemainingMs(t: TimerState, now: number): number {
  return t.running && t.endsAt !== null ? t.endsAt - now : t.remainingMs;
}

/** Applies a timer command. Returns the new state, or an error message. */
export function applyTimer(t: TimerState, cmd: TimerCommand, now: number): TimerState | string {
  const next: TimerState = { ...t };
  if (cmd.label !== undefined) next.label = cmd.label.trim().slice(0, TIMER_LABEL_MAX) || null;
  if (cmd.style !== undefined) next.style = cmd.style;
  if (cmd.corner !== undefined) next.corner = cmd.corner;
  // Timers saved before corners / screens existed.
  if (!next.corner) next.corner = "top-right";
  if (!next.screens) next.screens = t.visible ? [MAIN_SCREEN] : [];
  const screen = cmd.screen ?? MAIN_SCREEN;
  const remaining = timerRemainingMs(t, now);
  switch (cmd.action) {
    case "SET": {
      const s = cmd.seconds;
      if (s === undefined || !Number.isInteger(s) || s < 1 || s > TIMER_MAX_SECONDS) return "Timer length must be between 1 second and 24 hours";
      next.durationSeconds = s;
      next.remainingMs = s * 1000;
      next.running = false;
      next.endsAt = null;
      break;
    }
    case "START":
      if (t.running) break;
      // Finished (or in overtime): start again from the full length.
      next.remainingMs = remaining > 0 ? remaining : t.durationSeconds * 1000;
      next.endsAt = now + next.remainingMs;
      next.running = true;
      break;
    case "PAUSE":
      if (!t.running) break;
      next.remainingMs = remaining;
      next.endsAt = null;
      next.running = false;
      break;
    case "RESET":
      next.remainingMs = t.durationSeconds * 1000;
      next.endsAt = null;
      next.running = false;
      break;
    case "ADJUST": {
      const s = cmd.seconds;
      if (s === undefined || !Number.isInteger(s) || s === 0 || Math.abs(s) > TIMER_MAX_SECONDS) return "Adjustment must be a whole number of seconds";
      next.remainingMs = remaining + s * 1000;
      if (t.running) next.endsAt = now + next.remainingMs;
      break;
    }
    case "SHOW":
      if (!next.screens.includes(screen)) next.screens = [...next.screens, screen];
      break;
    case "HIDE":
      next.screens = next.screens.filter((s) => s !== screen);
      break;
    case "UPDATE": // label / style / corner only
      break;
  }
  next.visible = next.screens.length > 0;
  return next;
}

/** "4:59", "1:02:03", overtime "-0:12". Counts up to the next whole second. */
export function formatTimer(ms: number): string {
  const over = ms <= -1000;
  const total = over ? Math.floor(-ms / 1000) : Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const body = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  return over ? `-${body}` : body;
}
