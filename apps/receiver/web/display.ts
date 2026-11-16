import type { Command, DisplayContent, ReceiverState, ResolvedFile, ScreenState, ServerMessage, TimerState } from "@resonance/shared";
import { formatTimer, timerRemainingMs } from "@resonance/shared/timer";
import { ImageRenderer } from "./renderers/image";
import { MediaRenderer } from "./renderers/media";
import type { Renderer } from "./renderers/types";
import { WebRenderer } from "./renderers/web";

/**
 * Resonance display: the fullscreen window on the projector / LED screen.
 * Receives commands from the local receiver over WebSocket, renders content
 * with the matching renderer, and reports results and status back.
 * Nothing but content, the idle screen, the holding screen and the stage
 * timer (when an operator shows it) is ever shown to the audience.
 */

const $ = (id: string) => document.getElementById(id)!;
/** Which presentation screen this window is (the desktop app opens one per screen). */
const screenId = new URLSearchParams(location.search).get("screen") || "main";
const stage = $("stage");
const idle = $("idle");
const holding = $("holding");

let ws: WebSocket | null = null;
let renderer: Renderer | null = null;
let current: { file: ResolvedFile } | null = null;
let needsInteraction = false;
let statusTimer: number | null = null;
let backoff = 500;

/** Heavy renderers (PDF.js, PowerPoint) are loaded on first use. */
async function createRenderer(file: ResolvedFile): Promise<Renderer> {
  switch (file.category) {
    case "image":
      return new ImageRenderer();
    case "video":
      return new MediaRenderer("video");
    case "audio":
      return new MediaRenderer("audio");
    case "web_content":
      return new WebRenderer();
    case "document":
      return new (await import("./renderers/pdf")).PdfRenderer();
    case "presentation":
      return new (await import("./renderers/presentation")).PresentationRenderer();
  }
}

function contentStatus(): DisplayContent | null {
  if (!current || !renderer) return null;
  const { showing, ...status } = renderer.status();
  const f = showing ?? current.file;
  return { eventId: f.eventId, fileId: f.fileId, itemId: current.file.itemId, name: f.name, category: f.category, ...status };
}

/** Coalesces status updates (media fires timeupdate several times a second). */
function reportStatus() {
  if (statusTimer !== null) return;
  statusTimer = window.setTimeout(() => {
    statusTimer = null;
    send({ type: "status", current: contentStatus(), needsInteraction, transitioning: transitionDone !== null });
  }, 100);
}

function send(msg: unknown) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function showIdle(show: boolean) {
  idle.classList.toggle("hidden", !show);
}

function setHolding(active: boolean, message: string | null) {
  const wasActive = !holding.classList.contains("hidden");
  holding.classList.toggle("hidden", !active);
  $("holding-message").textContent = message ?? "";
  if (active) renderer?.suspend();
  else if (wasActive) renderer?.resume?.();
}

// ------------------------------------------------------------------ timer

const timerEl = $("timer");
let timer: TimerState | null = null;
let timerTick: number | null = null;

/** Same computer as the receiver, so the receiver's clock is ours. */
function drawTimer() {
  if (!timer) return;
  const ms = timerRemainingMs(timer, Date.now());
  $("timer-time").textContent = formatTimer(ms);
  timerEl.classList.toggle("over", ms <= -1000);
  timerEl.classList.toggle("ending", ms > -1000 && ms <= 60_000);
}

function setTimer(t: TimerState) {
  timer = t;
  const shown = t.screens ? t.screens.includes(screenId) : t.visible;
  timerEl.classList.toggle("hidden", !shown);
  timerEl.classList.toggle("corner", t.style === "corner");
  timerEl.classList.toggle("full", t.style === "full");
  for (const c of ["top-left", "top-right", "bottom-left", "bottom-right"]) timerEl.classList.toggle(`pos-${c}`, (t.corner ?? "top-right") === c);
  $("timer-label").textContent = t.label ?? "";
  drawTimer();
  const tick = shown && t.running;
  if (tick && timerTick === null) timerTick = window.setInterval(drawTimer, 200);
  if (!tick && timerTick !== null) {
    clearInterval(timerTick);
    timerTick = null;
  }
}

// ------------------------------------------------------------------ transition video

const transitionEl = document.getElementById("transition") as HTMLVideoElement;
/** Set while the transition between program items plays; called when it ends (or is cut short). */
let transitionDone: (() => void) | null = null;
let transitionSafety: number | null = null;

function endTransition() {
  if (!transitionDone) return;
  const done = transitionDone;
  transitionDone = null;
  if (transitionSafety !== null) clearTimeout(transitionSafety);
  transitionSafety = null;
  transitionEl.pause();
  transitionEl.classList.add("hidden");
  transitionEl.removeAttribute("src");
  transitionEl.load();
  reportStatus();
  done();
}

/**
 * Plays the transition video above everything on the stage. Resolves when it
 * ends, fails, or is cut short by the next command. With sound when allowed,
 * muted otherwise (it never waits for a click).
 */
function playTransition(t: { url: string; mimeType: string }): Promise<void> {
  endTransition();
  return new Promise((resolve) => {
    transitionDone = resolve;
    transitionEl.muted = false;
    transitionEl.src = t.url;
    transitionEl.classList.remove("hidden");
    transitionEl.onended = endTransition;
    transitionEl.onerror = endTransition;
    // Never stuck on the transition (a broken file, a very long video).
    transitionSafety = window.setTimeout(endTransition, 60_000);
    transitionEl.play().catch(() => {
      transitionEl.muted = true;
      transitionEl.play().catch(endTransition);
    });
    reportStatus();
  });
}

function closeContent() {
  renderer?.close();
  renderer = null;
  current = null;
  stage.replaceChildren();
  showIdle(true);
}

async function execute(msg: Extract<ServerMessage, { type: "execute" }>) {
  const cmd: Command = msg.command;
  // Any command cuts a playing transition short (the operator moved on).
  endTransition();
  switch (cmd.type) {
    case "OPEN_FILE": {
      closeContent();
      if (msg.event) $("idle-title").textContent = msg.event.title;
      const file = msg.file!;
      // Another program item: the transition plays above while the file opens underneath;
      // the file starts (when asked to) once the transition has finished.
      const transition = msg.transition ? playTransition(msg.transition) : null;
      const r = await createRenderer(file);
      current = { file };
      renderer = r;
      showIdle(false);
      if (transition && cmd.autoplay) {
        void transition.then(() => {
          if (renderer === r) void r.command({ type: "PLAY" }).catch(() => {});
        });
      }
      try {
        await r.open(file, {
          stage,
          playlist: msg.playlist ?? [],
          autoplay: transition ? false : (cmd.autoplay ?? false),
          onChange: reportStatus,
          onNeedsInteraction: () => {
            needsInteraction = true;
            $("interaction").classList.remove("hidden");
            reportStatus();
          },
        });
      } catch (err) {
        // Media autoplay blocked: the file is open and paused; keep it.
        if (renderer === r && r.status().playback === "paused" && needsInteraction) throw err;
        closeContent();
        throw err;
      }
      return;
    }
    case "CLOSE_FILE":
      return closeContent();
    case "SHOW_HOLDING_SCREEN":
      return setHolding(true, cmd.message?.trim() || null);
    case "RETURN_TO_EVENT":
      return setHolding(false, null);
    default:
      if (!renderer) throw new Error("Nothing is open on the display");
      return renderer.command(cmd);
  }
}

// ------------------------------------------------------------------ screen settings

let identifyTimer: number | null = null;

/** Label, number and fit mode of this screen (operator settings). */
function applyScreen(s: ScreenState) {
  const changed = document.body.dataset.fit !== s.fit;
  document.body.dataset.fit = s.fit;
  $("identify-number").textContent = String(s.number);
  $("identify-label").textContent = s.label;
  if (changed) window.dispatchEvent(new Event("resize")); // renderers re-fit
}

function identify() {
  $("identify").classList.remove("hidden");
  if (identifyTimer !== null) clearTimeout(identifyTimer);
  identifyTimer = window.setTimeout(() => $("identify").classList.add("hidden"), 3000);
}

function applyState(state: ReceiverState) {
  const me = state.screens?.find((s) => s.id === screenId);
  const holdingState = me?.holding ?? state.holding;
  setHolding(holdingState.active, holdingState.message);
  if (me) applyScreen(me);
  if (state.timer) setTimer(state.timer);
}

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    backoff = 500;
    $("offline").classList.add("hidden");
    ws!.send(JSON.stringify({ type: "hello", role: "display", screen: screenId }));
  };
  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data as string) as ServerMessage;
    if (msg.type === "welcome") {
      applyState(msg.state);
      reportStatus();
    } else if (msg.type === "timer") {
      setTimer(msg.timer);
    } else if (msg.type === "screen") {
      applyScreen(msg.screen);
    } else if (msg.type === "identify") {
      identify();
    } else if (msg.type === "execute") {
      try {
        await execute(msg);
        send({ type: "result", id: msg.id, ok: true });
      } catch (err) {
        send({ type: "result", id: msg.id, ok: false, error: (err as Error).message });
      }
      reportStatus();
    }
  };
  ws.onclose = () => {
    $("offline").classList.remove("hidden");
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 5000);
  };
}

document.addEventListener("click", () => {
  if (!needsInteraction) return;
  needsInteraction = false;
  $("interaction").classList.add("hidden");
  reportStatus();
});

// Keyboard fallback for the local operator (also handy in plain-browser mode).
document.addEventListener("keydown", (e) => {
  if (e.key === "f" || e.key === "F11") {
    e.preventDefault();
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => {});
  }
});

connect();
