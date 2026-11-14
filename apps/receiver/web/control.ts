import type { Command, LocalEventSummary, ManifestFile, ReceiverState, ServerMessage, TimerAction, TimerState } from "@resonance/shared";
import { formatTimer, timerRemainingMs } from "@resonance/shared/timer";

/**
 * Resonance live control — served by the receiver on the venue LAN and used
 * from the coordinator's tablet (or the operator console on the presentation
 * computer). Works without internet. Pairs once with the receiver's PIN.
 */

interface LocalManifest {
  revision: string;
  event: { id: string; title: string };
  items: { id: string; title: string; plannedStart: string; fileIds: string[] }[];
  files: ManifestFile[];
  local: { syncedAt: string; files: Record<string, { status: string }> };
}

const TOKEN_KEY = "resonance.controllerToken";
const EVENT_KEY = "resonance.selectedEvent";
const app = document.getElementById("app")!;

// Operator console passes its token in the URL fragment (never sent over the network).
const hashToken = new URLSearchParams(location.hash.slice(1)).get("token");
if (hashToken) {
  store(TOKEN_KEY, hashToken);
  history.replaceState(null, "", location.pathname);
}
const operator = !!hashToken || load("resonance.operator") === "1";
if (hashToken) store("resonance.operator", "1");

let token = load(TOKEN_KEY);
let ws: WebSocket | null = null;
let connected = false;
let state: ReceiverState | null = null;
let manifest: LocalManifest | null = null;
let selectedEvent = load(EVENT_KEY);
let backoff = 500;
let operatorInfo: { pin: string; controlUrls: string[] } | null = null;
interface VerifyFile { fileId: string; displayName: string; required: boolean; status: string; error: string | null }
let readiness: { eventId: string; ready: boolean; files: VerifyFile[]; at: number } | null = null;
let verifying = false;
/** Receiver clock minus ours, so a running timer reads the same here as on the projector. */
let clockOffset = 0;
let timerMinutes = "";
let timerLabel: string | null = null;
const pending = new Map<string, { command: Command; sentAt: number; label: string }>();

function load(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function store(k: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
}

// crypto.randomUUID needs a secure context; LAN http pages are not one.
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: (Node | string | null | false)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k in el && typeof v !== "string") (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== false) el.append(c);
  return el;
}

function toast(text: string, ok = false) {
  const t = h("div", { class: `toast ${ok ? "ok" : ""}` }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), ok ? 1500 : 5000);
}

async function api<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  if (res.status === 401) {
    unpair();
    throw new Error("Not paired");
  }
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return (await res.json()) as T;
}

function unpair() {
  token = null;
  store(TOKEN_KEY, null);
  ws?.close();
  render();
}

// ------------------------------------------------------------------ commands

function sendCommand(command: Command, label: string) {
  const id = newId();
  pending.set(id, { command, sentAt: Date.now(), label });
  transmit(id);
  render();
  setTimeout(() => {
    if (pending.delete(id)) {
      toast(`${label}: no response from the receiver`);
      render();
    }
  }, 12_000);
}

function transmit(id: string) {
  const p = pending.get(id);
  if (p && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "command", id, command: p.command }));
}

function connect() {
  if (!token) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => ws!.send(JSON.stringify({ type: "hello", role: "controller", token }));
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data as string) as ServerMessage;
    if (msg.type === "welcome" || msg.type === "state") clockOffset = msg.serverTime - Date.now();
    if (msg.type === "welcome") {
      connected = true;
      backoff = 500;
      state = msg.state;
      // Retry anything sent while we were disconnected (the receiver de-duplicates ids).
      for (const id of pending.keys()) transmit(id);
      void ensureEvent();
      if (operator) void loadOperatorInfo();
    } else if (msg.type === "state") {
      state = msg.state;
      void ensureEvent();
    } else if (msg.type === "ack") {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (p && !msg.ok) toast(`${p.label}: ${msg.error ?? "failed"}`);
    } else if (msg.type === "error") {
      toast(msg.message);
    }
    render();
  };
  ws.onclose = (ev) => {
    connected = false;
    if (ev.code === 4003) return unpair();
    render();
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 5000);
  };
}

let loadingManifest = false;

/**
 * Loads the selected event's program, and reloads it whenever the receiver
 * reports a newer sync of that event (files added or replaced, program
 * changed on the platform) — no page reload needed on the tablet.
 */
async function ensureEvent() {
  if (!state || loadingManifest) return;
  const ids = state.events.map((e) => e.id);
  if (!selectedEvent || !ids.includes(selectedEvent)) selectedEvent = ids[0] ?? null;
  if (!selectedEvent) return;
  const summary = state.events.find((e) => e.id === selectedEvent);
  const stale =
    manifest?.event.id !== selectedEvent ||
    (summary !== undefined && (summary.revision !== manifest.revision || summary.syncedAt !== manifest.local.syncedAt));
  if (!stale) return;
  loadingManifest = true;
  try {
    await loadManifest(selectedEvent);
  } finally {
    loadingManifest = false;
  }
}

async function loadManifest(id: string) {
  try {
    manifest = await api<LocalManifest>(`/api/events/${id}`);
    selectedEvent = id;
    store(EVENT_KEY, id);
  } catch (err) {
    toast((err as Error).message);
  }
  render();
}

async function loadOperatorInfo() {
  try {
    operatorInfo = await api(`/api/operator`);
  } catch {
    operatorInfo = null;
  }
  render();
}

// ------------------------------------------------------------------ views

function pairView() {
  const pin = h("input", { inputmode: "numeric", maxlength: "6", placeholder: "6-digit PIN", autocomplete: "off" }) as HTMLInputElement;
  const name = h("input", { type: "text", placeholder: "This device's name (e.g. Coordinator iPad)", maxlength: "80" }) as HTMLInputElement;
  const submit = async (e: Event) => {
    e.preventDefault();
    const res = await fetch("/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin: pin.value.trim(), name: name.value.trim() || "Tablet" }),
    });
    const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
    if (!res.ok || !data.token) return toast(data.error ?? "Pairing failed");
    token = data.token;
    store(TOKEN_KEY, token);
    connect();
    render();
  };
  return h(
    "form",
    { class: "card", onsubmit: submit, style: "display:flex;flex-direction:column;gap:12px;max-width:420px;margin:10vh auto" },
    h("h1", {}, "RESONANCE · LIVE CONTROL"),
    h("p", { class: "muted" }, "Enter the PIN shown on the presentation computer to pair this device."),
    pin,
    name,
    h("button", { class: "primary", type: "submit" }, "Pair"),
  );
}

const fmtTime = (s: number | null) => (s === null ? "--:--" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`);
const isPending = (type: Command["type"]) => [...pending.values()].some((p) => p.command.type === type);

function btn(label: string, command: Command, cls = "", disabled = false) {
  return h(
    "button",
    { class: `${cls} ${isPending(command.type) ? "pending" : ""}`, disabled: disabled || !connected, onclick: () => sendCommand(command, label) },
    label,
  );
}

async function syncNow() {
  try {
    const res = await fetch("/api/sync", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) toast(data.error ?? `Sync failed (HTTP ${res.status})`);
  } catch {
    toast("Could not reach the presentation computer");
  }
}

const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "never");

/** Sync with the platform: automatic (on platform changes, on reconnect, periodically) and manual. */
function syncCard(s: ReceiverState) {
  const r = s.receiver;
  if (!r.platformConfigured) {
    return h("div", { class: "card small muted" }, "Offline-only mode: this presentation computer is not connected to a platform, so it shows the files already stored on it.");
  }
  return h(
    "div",
    { class: "card spread", "data-testid": "sync-card" },
    h(
      "div",
      { style: "display:flex;flex-direction:column;gap:2px" },
      h("strong", {}, r.syncing ? "Syncing with the platform…" : `Last synced ${clock(r.lastSyncAt)}`),
      h(
        "span",
        { class: "small muted" },
        r.platformOnline ? "Updates arrive automatically when files change on the platform." : "Platform unreachable — showing the files already on this computer; syncs when the connection returns.",
      ),
      r.syncError ? h("span", { class: "small", style: "color:var(--danger)" }, `Last sync problem: ${r.syncError}`) : null,
    ),
    h("button", { disabled: !connected || r.syncing, onclick: () => void syncNow() }, r.syncing ? "Syncing…" : "⟳ Sync now"),
  );
}

function statusBar(s: ReceiverState) {
  const d = s.display;
  return h(
    "div",
    { class: "card status-bar" },
    h("span", {}, h("span", { class: `dot ${connected ? "on" : ""}` }), connected ? "Receiver connected" : "Receiver offline — reconnecting…"),
    h("span", {}, h("span", { class: `dot ${d.connected ? (d.needsInteraction ? "warn" : "on") : ""}` }), d.connected ? (d.needsInteraction ? "Display needs a click to enable sound" : "Display ready") : "Display not connected"),
    d.screens ? h("span", { class: "muted" }, `${d.screens.length} screen(s)${d.screens.some((x) => x.presentation && !x.primary) ? " · presenting on external display" : ""}`) : null,
    h("span", {}, h("span", { class: `dot ${s.receiver.platformOnline ? "on" : "warn"}` }), s.receiver.platformOnline ? "Platform online" : "Offline mode (local files)"),
    s.receiver.syncing ? h("span", { class: "muted" }, "Syncing…") : null,
  );
}

function nowShowing(s: ReceiverState) {
  const c = s.current;
  const children: (Node | string | null)[] = [];
  if (!c) {
    children.push(h("div", { class: "muted" }, s.display.connected ? "Nothing open — showing the event screen." : "Display not connected."));
  } else {
    const paged = c.pageCount !== null;
    const media = c.category === "video" || c.category === "audio";
    children.push(
      h("div", { class: "spread" }, h("span", { class: "now-title" }, c.name), h("span", { class: "badge" }, c.category.replace("_", " "))),
      h(
        "div",
        { class: "muted small" },
        [paged ? `${c.category === "image" ? "Image" : c.category === "presentation" ? "Slide" : "Page"} ${c.page}/${c.pageCount}` : "", media || c.category === "image" ? c.playback : "", c.zoom !== null && c.zoom !== "fit" ? `zoom ${Math.round(c.zoom * 100)}%` : ""].filter(Boolean).join(" · "),
      ),
    );
    if (c.error) children.push(h("div", { class: "toast", style: "position:static;transform:none" }, c.error));
    if (media) {
      const seek = h("input", { type: "range", min: "0", max: String(c.duration ?? 0), step: "1", value: String(c.position ?? 0) }) as HTMLInputElement;
      seek.addEventListener("change", () => sendCommand({ type: "SEEK", position: Number(seek.value) }, "Seek"));
      const vol = h("input", { type: "range", min: "0", max: "1", step: "0.05", value: String(c.volume ?? 1) }) as HTMLInputElement;
      vol.addEventListener("change", () => sendCommand({ type: "SET_VOLUME", volume: Number(vol.value) }, "Volume"));
      children.push(
        h("div", { class: "spread small muted" }, h("span", {}, fmtTime(c.position)), h("span", {}, fmtTime(c.duration))),
        seek,
        h("div", { class: "small muted" }, `Volume ${Math.round((c.volume ?? 1) * 100)}%`),
        vol,
      );
    }
    const transport: Node[] = [];
    if (media) {
      transport.push(
        btn("⏮ −10 s", { type: "PREVIOUS" }),
        c.playback === "playing" ? btn("⏸ Pause", { type: "PAUSE" }, "primary") : btn("▶ Play", { type: "PLAY" }, "primary"),
        btn("⏹ Stop", { type: "STOP" }),
        btn("+10 s ⏭", { type: "NEXT" }),
      );
    } else if (paged) {
      transport.push(btn("◀ Previous", { type: "PREVIOUS" }, "", (c.page ?? 1) <= 1 && c.category !== "image"), btn("Next ▶", { type: "NEXT" }, "primary", (c.page ?? 1) >= (c.pageCount ?? 1) && c.category !== "image"));
      if (c.category === "image" && (c.pageCount ?? 0) > 1) {
        transport.push(c.playback === "playing" ? btn("⏸ Stop slideshow", { type: "PAUSE" }) : btn("▶ Slideshow", { type: "PLAY" }));
      }
    }
    if (c.category === "web_content") {
      transport.push(btn("◀ Back / up", { type: "PREVIOUS" }), btn("Next / down ▶", { type: "NEXT" }, "primary"), btn("⟲ Reload", { type: "STOP" }));
    }
    if (c.category === "image" || c.category === "document" || c.category === "web_content" || c.category === "presentation") {
      const z = typeof c.zoom === "number" ? c.zoom : 1;
      transport.push(
        btn("Zoom −", { type: "SET_ZOOM", zoom: Math.max(0.25, Math.round((z - 0.25) * 100) / 100) }),
        btn("Fit", { type: "SET_ZOOM", zoom: "fit" }),
        btn("Zoom +", { type: "SET_ZOOM", zoom: Math.min(8, Math.round((z + 0.25) * 100) / 100) }),
      );
    }
    transport.push(btn("✕ Close", { type: "CLOSE_FILE" }));
    children.push(h("div", { class: "transport" }, ...transport));
  }
  return h("div", { class: "card", style: "display:flex;flex-direction:column;gap:10px" }, h("h2", {}, "Now showing"), ...children);
}

function holdingCard(s: ReceiverState) {
  const msg = h("input", { type: "text", placeholder: "Optional message (e.g. We will be right back)", maxlength: "200" }) as HTMLInputElement;
  return h(
    "div",
    { class: `card ${s.holding.active ? "holding-on" : ""}`, style: "display:flex;flex-direction:column;gap:10px" },
    s.holding.active
      ? h("div", {}, h("strong", {}, "Holding screen is ON"), s.holding.message ? h("span", { class: "muted" }, ` — “${s.holding.message}”`) : null)
      : msg,
    s.holding.active
      ? btn("Return to event", { type: "RETURN_TO_EVENT" }, "ok hold-btn")
      : h("button", { class: "danger hold-btn", disabled: !connected, onclick: () => sendCommand({ type: "SHOW_HOLDING_SCREEN", message: msg.value.trim() || undefined }, "Holding screen") }, "SHOW HOLDING SCREEN"),
  );
}

// ------------------------------------------------------------------ timer

const timerCmd = (action: TimerAction, extra: Omit<Extract<Command, { type: "TIMER" }>, "type" | "action"> = {}): Command => ({ type: "TIMER", action, ...extra });

function timerText(t: TimerState) {
  const ms = timerRemainingMs(t, Date.now() + clockOffset);
  return { ms, text: formatTimer(ms) };
}

/** Updates the running timer in place (a full re-render every second would disturb inputs). */
function tickTimers() {
  if (!state?.timer) return;
  const { ms, text } = timerText(state.timer);
  for (const el of document.querySelectorAll<HTMLElement>("[data-timer]")) {
    el.textContent = text;
    el.classList.toggle("timer-over", ms <= -1000);
    el.classList.toggle("timer-ending", ms > -1000 && ms <= 60_000);
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-timer-state]")) el.textContent = timerStatus(state.timer, ms);
}
setInterval(tickTimers, 250);

function timerStatus(t: TimerState, ms: number) {
  if (t.running) return ms <= -1000 ? "Over time" : "Running";
  if (ms <= -1000) return "Paused · over time";
  return t.remainingMs === t.durationSeconds * 1000 ? `Ready · ${formatTimer(t.durationSeconds * 1000)}` : "Paused";
}

function timerCard(s: ReceiverState) {
  const t = s.timer;
  const { ms, text } = timerText(t);
  const minutes = h("input", { type: "text", inputmode: "decimal", placeholder: "Minutes", maxlength: "5", value: timerMinutes, style: "width:7em" }) as HTMLInputElement;
  minutes.addEventListener("input", () => (timerMinutes = minutes.value));
  const setCustom = () => {
    const m = Number(minutes.value.replace(",", "."));
    if (!(m > 0) || m * 60 > 24 * 3600) return toast("Enter a length in minutes (up to 24 hours)");
    timerMinutes = "";
    sendCommand(timerCmd("SET", { seconds: Math.round(m * 60) }), "Timer length");
  };
  minutes.addEventListener("keydown", (e) => e.key === "Enter" && setCustom());
  const label = h("input", { type: "text", placeholder: "Title above the timer (optional, e.g. speaker name)", maxlength: "80", value: timerLabel ?? t.label ?? "", style: "flex:1;min-width:12em" }) as HTMLInputElement;
  label.addEventListener("input", () => (timerLabel = label.value));
  const applyLabel = () => {
    timerLabel = null;
    sendCommand(timerCmd("UPDATE", { label: label.value }), "Timer title");
  };
  label.addEventListener("keydown", (e) => e.key === "Enter" && applyLabel());
  const styleBtn = (style: TimerState["style"], text: string) =>
    h("button", { class: t.style === style ? "active-choice" : "", disabled: !connected, "aria-pressed": String(t.style === style), onclick: () => sendCommand(timerCmd("UPDATE", { style }), "Timer style") }, text);

  return h(
    "div",
    { class: `card ${t.visible ? "timer-on" : ""}`, style: "display:flex;flex-direction:column;gap:10px", "data-testid": "timer-card" },
    h(
      "div",
      { class: "spread" },
      h("h2", {}, "Stage timer"),
      h("span", { class: `badge ${t.visible ? "badge-on" : ""}`, "data-testid": "timer-visibility" }, t.visible ? "● On the projector" : "Hidden from the projector"),
    ),
    h(
      "div",
      { class: "spread", style: "align-items:flex-end" },
      h("div", {}, t.label ? h("div", { class: "muted small" }, t.label) : null, h("div", { class: `timer-big ${ms <= -1000 ? "timer-over" : ms <= 60_000 ? "timer-ending" : ""}`, "data-timer": "" }, text)),
      h("div", { class: "muted small", "data-timer-state": "" }, timerStatus(t, ms)),
    ),
    h(
      "div",
      { class: "transport" },
      t.running ? btn("⏸ Pause", timerCmd("PAUSE"), "primary") : btn("▶ Start", timerCmd("START"), "primary"),
      btn("↺ Reset", timerCmd("RESET")),
      btn("− 1 min", timerCmd("ADJUST", { seconds: -60 })),
      btn("+ 1 min", timerCmd("ADJUST", { seconds: 60 })),
    ),
    h(
      "div",
      { class: "row" },
      h("span", { class: "muted small" }, "Length"),
      ...[5, 10, 15, 20, 30, 45].map((m) => btn(`${m} min`, timerCmd("SET", { seconds: m * 60 }), t.durationSeconds === m * 60 ? "active-choice" : "")),
      h("span", { class: "row", style: "flex-wrap:nowrap" }, minutes, h("button", { disabled: !connected, onclick: setCustom }, "Set")),
    ),
    h("div", { class: "row" }, label, h("button", { disabled: !connected, onclick: applyLabel }, "Apply title")),
    h(
      "div",
      { class: "row" },
      t.visible ? btn("Hide from projector", timerCmd("HIDE"), "hold-btn") : btn("SHOW ON PROJECTOR", timerCmd("SHOW"), "ok hold-btn"),
      h("span", { class: "muted small" }, "Shown as"),
      styleBtn("corner", "Corner"),
      styleBtn("full", "Full screen"),
    ),
    h("div", { class: "muted small" }, "The timer keeps running while hidden. It does not appear over live websites."),
  );
}

function programCard(s: ReceiverState) {
  const events = s.events;
  const picker = h(
    "select",
    { onchange: (e: Event) => void loadManifest((e.target as HTMLSelectElement).value) },
    ...events.map((e: LocalEventSummary) => h("option", { value: e.id, selected: e.id === selectedEvent }, `${e.title} — ${e.syncedFiles}/${e.totalFiles} files${e.ready ? "" : " (NOT READY)"}`)),
  );
  const body: Node[] = [];
  if (!events.length) body.push(h("p", { class: "muted" }, "No events are stored on this presentation computer yet. Assign it to an event on the platform; it syncs automatically when online."));
  if (manifest && manifest.event.id === selectedEvent) {
    const fileById = new Map(manifest.files.map((f) => [f.fileId, f]));
    for (const item of manifest.items) {
      const files = item.fileIds.map((id) => fileById.get(id)).filter((f): f is ManifestFile => !!f);
      body.push(
        h(
          "div",
          { class: "item" },
          h("div", { class: "spread" }, h("strong", {}, item.title), h("span", { class: "muted small" }, new Date(item.plannedStart).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))),
          files.length
            ? h(
                "div",
                { class: "files" },
                ...files.map((f) => {
                  const ok = manifest!.local.files[f.fileId]?.status === "synced";
                  const active = s.current?.fileId === f.fileId;
                  return h(
                    "button",
                    {
                      class: `file-btn ${active ? "active" : ""}`,
                      disabled: !connected || !ok,
                      title: ok ? "" : "Not available locally",
                      onclick: () => sendCommand({ type: "OPEN_FILE", eventId: manifest!.event.id, fileId: f.fileId, itemId: item.id, autoplay: f.category === "video" || f.category === "audio" }, `Open ${f.displayName}`),
                    },
                    `${ok ? "" : "⚠ "}${f.mimeType === "text/uri-list" ? "🌐 " : ""}${f.displayName}`,
                  );
                }),
              )
            : h("div", { class: "muted small" }, "No files"),
        ),
      );
    }
    const unassigned = manifest.files.filter((f) => !manifest!.items.some((i) => i.fileIds.includes(f.fileId)));
    if (unassigned.length) {
      body.push(
        h(
          "div",
          { class: "item" },
          h("strong", { class: "muted" }, "Other event files"),
          h("div", { class: "files" }, ...unassigned.map((f) => h("button", { class: "file-btn", disabled: !connected || manifest!.local.files[f.fileId]?.status !== "synced", onclick: () => sendCommand({ type: "OPEN_FILE", eventId: manifest!.event.id, fileId: f.fileId }, `Open ${f.displayName}`) }, f.displayName))),
        ),
      );
    }
  }
  return h("div", { class: "card", style: "display:flex;flex-direction:column;gap:8px" }, h("div", { class: "spread" }, h("h2", {}, "Program"), events.length > 1 ? picker : null), ...body);
}

async function runReadiness() {
  if (!selectedEvent || verifying) return;
  verifying = true;
  render();
  try {
    const res = await fetch(`/api/events/${selectedEvent}/verify`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    const data = (await res.json()) as { ready?: boolean; files?: VerifyFile[]; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    readiness = { eventId: selectedEvent, ready: !!data.ready, files: data.files ?? [], at: Date.now() };
  } catch (err) {
    toast(`Readiness check failed: ${(err as Error).message}`);
  } finally {
    verifying = false;
    render();
  }
}

/** Local, offline readiness: every file re-hashed + viewer + screens. */
function readinessCard(s: ReceiverState) {
  if (!selectedEvent) return null;
  const r = readiness?.eventId === selectedEvent ? readiness : null;
  const d = s.display;
  const rows: [boolean | null, string][] = [
    [d.connected, d.connected ? "Presentation viewer running" : "Presentation viewer not running"],
    [d.connected ? !d.needsInteraction : null, d.needsInteraction ? "Display needs one click to enable sound" : "Sound / autoplay allowed"],
    [d.screens ? d.screens.some((x) => x.presentation && !x.primary) : null, d.screens ? (d.screens.some((x) => x.presentation && !x.primary) ? "External display in use" : "No external display detected") : "External display: unknown (browser mode)"],
  ];
  const problems = r?.files.filter((f) => f.status !== "synced") ?? [];
  const ready = r ? r.ready && d.connected : null;
  return h(
    "div",
    { class: "card", style: "display:flex;flex-direction:column;gap:8px" },
    h(
      "div",
      { class: "spread" },
      h("h2", {}, "Readiness"),
      h("button", { disabled: verifying, onclick: () => void runReadiness() }, verifying ? "Checking files…" : r ? "Check again" : "Check readiness"),
    ),
    ready === null ? h("div", { class: "muted small" }, "Verifies every file on this computer against its checksum (works offline).") : h("div", { class: "now-title", style: `color:var(${ready ? "--ok" : "--danger"})` }, ready ? "✓ Ready to start" : "✗ Not ready"),
    ...rows.map(([ok, text]) => h("div", { class: "small" }, h("span", { class: `dot ${ok === null ? "warn" : ok ? "on" : ""}` }), text)),
    r ? h("div", { class: "small" }, h("span", { class: `dot ${problems.length ? "" : "on"}` }), problems.length ? `${problems.length} file problem(s):` : `All ${r.files.length} files present and verified`) : null,
    ...problems.map((f) => h("div", { class: "small muted", style: "padding-left:16px" }, `${f.displayName}: ${f.status}${f.required ? "" : " (not assigned to an item)"}`)),
  );
}

function operatorCard() {
  if (!operator || !operatorInfo) return null;
  return h(
    "div",
    { class: "card spread" },
    h("div", {}, h("div", { class: "muted small" }, "Pair a tablet: open on the same network"), ...operatorInfo.controlUrls.map((u) => h("div", {}, h("strong", {}, u)))),
    h("div", { style: "text-align:right" }, h("div", { class: "muted small" }, "PIN"), h("div", { class: "pin" }, operatorInfo.pin)),
  );
}

function render() {
  if (!token) {
    app.replaceChildren(pairView());
    return;
  }
  if (!state) {
    app.replaceChildren(h("p", { class: "muted" }, "Connecting to receiver…"));
    return;
  }
  // Preserve focus/typing in inputs across re-renders.
  const active = document.activeElement;
  if (active instanceof HTMLInputElement && active.type === "text" && active.value) return;
  app.replaceChildren(
    h("div", { class: "spread" }, h("h1", {}, "RESONANCE · LIVE"), h("span", { class: "muted small" }, state.receiver.deviceName ?? "")),
    statusBar(state),
    syncCard(state),
    operatorCard() ?? "",
    holdingCard(state),
    timerCard(state),
    nowShowing(state),
    programCard(state),
    readinessCard(state) ?? "",
    h("div", { class: "row" }, h("button", { onclick: () => confirm("Unpair this device?") && unpair() }, "Unpair this device")),
  );
}

render();
connect();
