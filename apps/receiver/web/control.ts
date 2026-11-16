import type { Command, LocalEventSummary, ManifestFile, ReceiverState, ScreenFit, ServerMessage, TimerAction, TimerState } from "@resonance/shared";
import { PURGEABLE_EVENT_STATUSES } from "@resonance/shared/purge";
import { formatTimer, TIMER_CORNERS, timerRemainingMs } from "@resonance/shared/timer";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownLeft,
  ArrowDownRight,
  ArrowRight,
  ArrowUpLeft,
  ArrowUpRight,
  CalendarX,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  createElement,
  Eye,
  EyeOff,
  FastForward,
  FileText,
  HardDrive,
  Hash,
  Trash2,
  Film,
  Globe,
  LogIn,
  LogOut,
  Radar,
  Wifi,
  Image as ImageIcon,
  ListOrdered,
  Maximize,
  Monitor,
  MonitorPlay,
  Music,
  Pause,
  Play,
  Presentation,
  RefreshCw,
  Rewind,
  RotateCcw,
  RotateCw,
  Settings2,
  ShieldCheck,
  Square,
  SquareStack,
  TabletSmartphone,
  Timer as TimerIcon,
  Undo2,
  Unlink,
  Volume2,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
  type IconNode,
} from "lucide";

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
const hashParams = new URLSearchParams(location.hash.slice(1));
const hashToken = hashParams.get("token");
/** PIN from the operator console's QR code (`/control#pin=123456`): pairing in one tap. */
const qrPin = /^\d{6}$/.test(hashParams.get("pin") ?? "") ? hashParams.get("pin") : null;
/** A browser paired from the platform workspace ("Open live control"): a tablet-like controller, not the operator console. */
const pairedToken = hashParams.get("paired")?.startsWith("rctl_") ? hashParams.get("paired") : null;
if (hashToken) store(TOKEN_KEY, hashToken);
if (pairedToken) {
  store(TOKEN_KEY, pairedToken);
  store("resonance.operator", "0");
}
if (hashToken || qrPin || pairedToken) history.replaceState(null, "", location.pathname);
const operator = !!hashToken || load("resonance.operator") === "1";
if (hashToken) store("resonance.operator", "1");

let token = load(TOKEN_KEY);
let ws: WebSocket | null = null;
let connected = false;
let state: ReceiverState | null = null;
let manifest: LocalManifest | null = null;
let selectedEvent = load(EVENT_KEY);
let backoff = 500;
let operatorInfo: { pin: string; controlUrls: string[]; qr: { url: string; svg: string }[] } | null = null;
let qrIndex = 0;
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
  let host = document.querySelector(".toast-host");
  if (!host) document.body.append((host = h("div", { class: "toast-host", role: "status", "aria-live": "polite" })));
  const t = h("div", { class: `toast ${ok ? "toast-ok" : "toast-error"}` }, createElement(ok ? CheckCircle2 : AlertCircle, { "aria-hidden": "true" }), text);
  host.append(t);
  setTimeout(() => t.remove(), ok ? 1500 : 5000);
}

async function api<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  if (res.status === 401) {
    unpair(true);
    throw new Error("Not paired");
  }
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Set when an administrator unpaired this device (shown on the pairing view). */
let unpairedNotice = false;

/** Forgets this device's token after the receiver rejected it (only an administrator can unpair). */
function unpair(byAdmin = false) {
  unpairedNotice = byAdmin;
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
    if (ev.code === 4003) return unpair(true);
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

// ------------------------------------------------------------------ icons & building blocks

/** Lucide icon as an inline SVG (bundled: works offline). */
const ic = (node: IconNode) => createElement(node, { "aria-hidden": "true" });

const MARK =
  '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="2.6" fill="#01d2b2"/><path d="M7.4 7.4a6.5 6.5 0 0 0 0 9.2M16.6 7.4a6.5 6.5 0 0 1 0 9.2" stroke="#01d2b2" stroke-width="2" stroke-linecap="round"/><path d="M4.2 4.2a11 11 0 0 0 0 15.6M19.8 4.2a11 11 0 0 1 0 15.6" stroke="#01d2b2" stroke-width="2" stroke-linecap="round" opacity=".45"/></svg>';

function wordmark(sub: string) {
  const m = h("span", { class: "wordmark-mark" });
  m.innerHTML = MARK;
  return h("span", { class: "wordmark" }, m, h("span", {}, "Resonance", h("small", {}, sub)));
}

function card(attrs: Record<string, unknown>, ...children: (Node | string | null | false)[]) {
  return h("section", { ...attrs, class: `card stack ${attrs.class ?? ""}` }, ...children);
}

function cardHead(icon: IconNode, title: string, right?: Node | null) {
  return h("div", { class: "card-head" }, h("h3", {}, h("span", { class: "card-title-icon" }, ic(icon)), title), right ?? null);
}

const fileIcon = (category: string, mime?: string) =>
  mime === "text/uri-list" || category === "web_content"
    ? Globe
    : category === "presentation"
      ? Presentation
      : category === "video"
        ? Film
        : category === "audio"
          ? Music
          : category === "image"
            ? ImageIcon
            : FileText;

// ------------------------------------------------------------------ theme

/** Per-device theme: light by default (like every portal), dark for dark venues, or follow the device. */
type Theme = "dark" | "light" | "auto";
const THEME_KEY = "resonance.theme";
let theme: Theme = (["dark", "light", "auto"] as const).find((t) => t === load(THEME_KEY)) ?? "light";
const prefersDark = matchMedia("(prefers-color-scheme: dark)");

function applyTheme() {
  const dark = theme === "dark" || (theme === "auto" && prefersDark.matches);
  document.body.classList.toggle("theme-dark", dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#060908" : "#f5f7f6");
}
prefersDark.addEventListener("change", applyTheme);
applyTheme();

function setTheme(t: Theme) {
  theme = t;
  store(THEME_KEY, t);
  applyTheme();
  render();
}

// ------------------------------------------------------------------ views

type View = "stage" | "program" | "system";
let view: View = (load("resonance.view") as View | null) ?? (matchMedia("(max-width: 759px)").matches ? "stage" : "program");
function setView(v: View) {
  view = v;
  store("resonance.view", v);
  render();
}

function pairView() {
  const pin = h("input", { class: "pin-input", inputmode: "numeric", maxlength: "6", placeholder: "••••••", autocomplete: "off", "aria-label": "PIN", value: qrPin ?? "" }) as HTMLInputElement;
  const name = h("input", { type: "text", placeholder: "e.g. Coordinator iPad", maxlength: "80" }) as HTMLInputElement;
  if (qrPin) setTimeout(() => name.focus(), 0);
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
    unpairedNotice = false;
    store(TOKEN_KEY, token);
    connect();
    render();
  };
  return h(
    "div",
    { class: "pair" },
    h(
      "form",
      { class: "card stack-lg", onsubmit: submit, style: "padding:28px" },
      wordmark("Live control"),
      h(
        "div",
        { class: "stack-sm" },
        h("h1", {}, "Pair this device"),
        unpairedNotice && h("div", { class: "alert alert-warn", role: "status" }, ic(Unlink), h("span", {}, "This device was unpaired by an administrator. Pair it again to continue.")),
        h("p", { class: "muted" }, qrPin ? "PIN filled in from the QR code. Name this device, then tap Pair." : "Enter the PIN shown on the presentation computer, or scan its QR code."),
      ),
      h("label", {}, "PIN", pin),
      h("label", {}, "Device name", name),
      h("button", { class: "btn-primary btn-lg btn-block", type: "submit" }, "Pair", ic(ArrowRight)),
    ),
  );
}


// ------------------------------------------------------------------ join an event (operator console)

/**
 * The presentation computer joins an event from here: events open for joining
 * are found on the local network (and the built-in platform), the operator
 * picks one and enters the event PIN from the administrator. No terminal.
 */
interface JoinableEvent { id: string; title: string; startsAt: string; venue: string | null }
interface DiscoveredPlatform { url: string; name: string; local: boolean; events: JoinableEvent[]; error?: string }
const join = {
  /** "Join another event" opened from System (already joined). */
  open: false,
  searching: false,
  searched: false,
  platforms: [] as DiscoveredPlatform[],
  computerName: "",
  typedUrl: "",
  showTyped: false,
  chosen: null as { platform: DiscoveredPlatform; event: JoinableEvent } | null,
  pin: "",
  busy: false,
  error: null as string | null,
  /** The join view is redrawn only when its own state changes (keeps typing and focus). */
  dirty: true,
};
/** The operator console shows "Join an event" when not connected, when asked, and when the platform has this computer on no event. */
const joinViewActive = () =>
  operator && !!state && (!state.receiver.platformConfigured || join.open || (state.receiver.assignedEvents === 0 && !state.receiver.joinedEvent));
function joinChanged() {
  join.dirty = true;
  render();
}

async function discover() {
  join.searching = true;
  join.error = null;
  joinChanged();
  try {
    const q = join.typedUrl.trim() ? `?url=${encodeURIComponent(join.typedUrl.trim())}` : "";
    const res = await fetch(`/api/join/discover${q}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
    const data = (await res.json()) as { computerName?: string; platforms?: DiscoveredPlatform[]; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    join.platforms = data.platforms ?? [];
    if (!join.computerName) join.computerName = data.computerName ?? "";
  } catch (err) {
    join.error = (err as Error).message;
  } finally {
    join.searching = false;
    join.searched = true;
    joinChanged();
  }
}

async function submitJoin(e: Event) {
  e.preventDefault();
  const c = join.chosen;
  if (!c || join.busy) return;
  const current = state?.receiver.joinedEvent;
  if (current && current.id !== c.event.id && !confirm(`Leave “${current.title}” and join “${c.event.title}”? The files of “${current.title}” are deleted from this computer.`)) return;
  join.busy = true;
  join.error = null;
  joinChanged();
  try {
    const res = await fetch("/api/join", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ platformUrl: c.platform.url, eventId: c.event.id, pin: join.pin.trim(), computerName: join.computerName.trim() || "Presentation computer" }),
    });
    const data = (await res.json().catch(() => ({}))) as { event?: { id: string; title: string }; error?: string };
    if (!res.ok || !data.event) throw new Error(data.error ?? `HTTP ${res.status}`);
    Object.assign(join, { open: false, chosen: null, pin: "", searched: false });
    selectedEvent = data.event.id;
    store(EVENT_KEY, selectedEvent);
    manifest = null;
    setView("program");
    toast(`Joined “${data.event.title}”. Files are syncing. To control from a tablet, scan the QR code in System.`, true);
  } catch (err) {
    join.error = (err as Error).message;
  } finally {
    join.busy = false;
    joinChanged();
  }
}

const fmtJoinDate = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function joinView() {
  if (!join.searched && !join.searching) queueMicrotask(() => void discover());
  const already = state?.receiver.platformConfigured;
  const head = h(
    "div",
    { class: "stack-sm" },
    wordmark("Presentation computer"),
    h("h1", {}, "Join an event"),
    h("p", { class: "muted" }, "Choose the event this computer presents, then enter the event PIN from the administrator."),
    state?.receiver.removed && !already
      ? h(
          "div",
          { class: "alert alert-warn", role: "status", "data-testid": "removed-notice" },
          ic(AlertCircle),
          h("span", {}, "An administrator removed this computer from the platform. Its event files were deleted and its tablets unpaired. To use it again, join an event with the new PIN from the administrator."),
        )
      : null,
  );

  if (join.chosen) {
    const c = join.chosen;
    const pin = h("input", { class: "pin-input", inputmode: "numeric", maxlength: "6", placeholder: "••••••", autocomplete: "off", "aria-label": "Event PIN", value: join.pin }) as HTMLInputElement;
    pin.addEventListener("input", () => (join.pin = pin.value.replace(/\D/g, "")));
    const name = h("input", { type: "text", maxlength: "120", value: join.computerName }) as HTMLInputElement;
    name.addEventListener("input", () => (join.computerName = name.value));
    setTimeout(() => pin.focus(), 0);
    return h(
      "div",
      { class: "pair join" },
      h(
        "form",
        { class: "card stack-lg", onsubmit: submitJoin, style: "padding:28px", "data-testid": "join-pin" },
        head,
        h("div", { class: "join-chosen" }, h("strong", {}, c.event.title), h("span", { class: "small muted" }, `${fmtJoinDate(c.event.startsAt)}${c.event.venue ? ` · ${c.event.venue}` : ""}`)),
        h("label", {}, "Event PIN", pin),
        h("label", {}, "This computer's name", name),
        join.error ? h("div", { class: "error", role: "alert" }, ic(AlertCircle), h("span", {}, join.error)) : null,
        h(
          "div",
          { class: "row" },
          h("button", { type: "button", class: "btn-ghost", onclick: () => ((join.chosen = null), (join.error = null), joinChanged()) }, ic(ChevronLeft), "Back"),
          h("button", { class: "btn-primary btn-lg grow", type: "submit", disabled: join.busy }, join.busy ? "Joining…" : "Join", ic(LogIn)),
        ),
      ),
    );
  }

  const groups = join.platforms.filter((p) => p.events.length || p.error);
  const list: Node[] = [];
  for (const p of groups) {
    list.push(
      h(
        "div",
        { class: "join-source" },
        ic(p.local ? Wifi : Globe),
        h("span", {}, p.local ? `On this network · ${p.name}` : `Online · ${p.name}`),
      ),
    );
    if (p.error) list.push(h("p", { class: "small muted" }, `Could not list events: ${p.error}`));
    for (const ev of p.events) {
      list.push(
        h(
          "button",
          { class: "join-event", "data-testid": "join-event", onclick: () => ((join.chosen = { platform: p, event: ev }), (join.pin = ""), (join.error = null), joinChanged()) },
          h("span", { class: "stack-xs" }, h("strong", {}, ev.title), h("span", { class: "small muted" }, `${fmtJoinDate(ev.startsAt)}${ev.venue ? ` · ${ev.venue}` : ""}`)),
          ic(ChevronRight),
        ),
      );
    }
  }
  const none = join.searched && !join.searching && !join.platforms.some((p) => p.events.length);
  const typed = h("input", { type: "text", placeholder: "e.g. 192.168.1.10:3000", "aria-label": "Platform address", value: join.typedUrl }) as HTMLInputElement;
  typed.addEventListener("input", () => (join.typedUrl = typed.value));
  return h(
    "div",
    { class: "pair join" },
    h(
      "div",
      { class: "card stack-lg", style: "padding:28px", "data-testid": "join-view" },
      head,
      h(
        "div",
        { class: "spread" },
        h("span", { class: "small strong text-2" }, join.searching ? "Looking for events…" : "Events open for joining"),
        h("button", { class: "btn-sm", disabled: join.searching, onclick: () => void discover() }, join.searching ? h("span", { class: "spinner" }) : ic(RefreshCw), "Refresh"),
      ),
      join.searching && !list.length ? h("div", { class: "join-searching" }, ic(Radar), h("span", { class: "muted" }, "Searching the local network…")) : null,
      ...list,
      none
        ? h(
            "div",
            { class: "empty" },
            ic(CalendarX),
            h("strong", {}, "No events are open for joining"),
            h("span", {}, "Ask an administrator to open joining in the event's Presentation tab on the platform, then tap Refresh."),
          )
        : null,
      join.error ? h("div", { class: "error", role: "alert" }, ic(AlertCircle), h("span", {}, join.error)) : null,
      join.showTyped
        ? h(
            "form",
            { class: "row", onsubmit: (e: Event) => (e.preventDefault(), void discover()) },
            h("label", { class: "grow" }, "Platform address", typed),
            h("button", { class: "btn-sm", type: "submit" }, "Look up"),
          )
        : h("button", { class: "btn-link small", onclick: () => ((join.showTyped = true), joinChanged()) }, "Not listed? Enter the platform address"),
      already ? h("button", { class: "btn-ghost", onclick: () => ((join.open = false), joinChanged()) }, ic(X), "Cancel") : null,
    ),
  );
}

/** System → This computer: the joined event and platform; join another event. */
/** Desktop app: leave the event (the platform confirms; the event's files are then deleted). */
async function leaveEvent() {
  const r = state?.receiver;
  const name = r?.joinedEvent?.title ?? "this event";
  if (!confirm(`Leave “${name}”? This computer stops presenting it and its files are deleted from this computer. You can join an event again with its PIN.`)) return;
  try {
    const res = await fetch("/api/join/leave", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    selectedEvent = null;
    store(EVENT_KEY, null);
    manifest = null;
    Object.assign(join, { open: false, chosen: null, pin: "", searched: false });
    toast(`Left “${name}”. Its files were removed from this computer.`, true);
    joinChanged();
  } catch (err) {
    toast((err as Error).message);
  }
}

function joinCard(s: ReceiverState) {
  const r = s.receiver;
  const inEvent = !!r.joinedEvent || (r.assignedEvents ?? 0) > 0;
  return card(
    { "data-testid": "join-card" },
    cardHead(
      Monitor,
      "This computer",
      h(
        "div",
        { class: "row" },
        r.platformConfigured && inEvent ? h("button", { class: "btn-sm btn-ghost", onclick: () => void leaveEvent(), "data-testid": "leave-event" }, ic(LogOut), "Leave event") : null,
        h("button", { class: "btn-sm", onclick: () => ((join.open = true), (join.searched = false), (join.chosen = null), joinChanged()) }, ic(LogIn), r.platformConfigured ? "Join another event" : "Join an event"),
      ),
    ),
    r.joinedEvent ? h("strong", {}, r.joinedEvent.title) : h("strong", {}, r.platformConfigured ? "Connected to the platform" : "Not in an event"),
    h(
      "span",
      { class: "small muted" },
      r.platformConfigured ? `${r.deviceName ? `“${r.deviceName}” on ` : ""}${r.platformUrl ?? "the platform"}` : "Join an event to download its files and present them.",
    ),
  );
}

const fmtTime = (s: number | null) => (s === null ? "--:--" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`);
const isPending = (type: Command["type"]) => [...pending.values()].some((p) => p.command.type === type);

// ------------------------------------------------------------------ screens

/** Screen chosen on this device for the stage controls (several screens: each shows its own content). */
let screenSel: string | null = load("resonance.screen");

interface ScreenView {
  id: string | null;
  label: string;
  multi: boolean;
  connected: boolean;
  current: ReceiverState["current"];
  holding: ReceiverState["holding"];
}

/** The selected screen, or the single-screen fields when there is only one. */
function screenView(s: ReceiverState): ScreenView {
  const list = s.screens ?? [];
  const sel = list.find((x) => x.id === screenSel) ?? list.find((x) => x.connected) ?? list[0];
  if (!sel) return { id: null, label: "Projector", multi: false, connected: s.display.connected, current: s.current, holding: s.holding };
  return { id: sel.id, label: sel.label, multi: list.length > 1, connected: sel.connected, current: sel.current, holding: sel.holding };
}

/** Commands from the stage controls go to the selected screen (unless they name one). */
function forScreen(command: Command): Command {
  if (command.screen || !state) return command;
  const v = screenView(state);
  return v.multi && v.id ? { ...command, screen: v.id } : command;
}

const timerShownOn = (t: TimerState, id: string | null) => (t.screens && id ? t.screens.includes(id) : t.visible);

function screenSwitch(s: ReceiverState) {
  const list = s.screens ?? [];
  if (list.length < 2) return null;
  const v = screenView(s);
  return h(
    "div",
    { class: "seg screen-switch", role: "group", "aria-label": "Screen" },
    ...list.map((x) =>
      h(
        "button",
        { "aria-pressed": String(x.id === v.id), onclick: () => ((screenSel = x.id), store("resonance.screen", x.id), render()) },
        h("span", { class: `dot ${x.connected ? (x.holding.active ? "off" : "on") : ""}` }),
        `${x.number} · ${x.label}`,
      ),
    ),
  );
}

/** A command button: disabled while disconnected, dimmed while its command is in flight. */
function btn(label: string, command: Command, cls = "", disabled = false, icon?: IconNode, iconAfter = false) {
  const cmd = forScreen(command);
  return h(
    "button",
    { class: `${cls} ${isPending(command.type) ? "btn-busy" : ""}`, disabled: disabled || !connected, onclick: () => sendCommand(cmd, label) },
    icon && !iconAfter ? ic(icon) : null,
    label,
    icon && iconAfter ? ic(icon) : null,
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

function topBar(s: ReceiverState) {
  const d = s.display;
  const chip = (cls: string, text: string) => h("span", { class: "status-chip" }, h("span", { class: `dot ${cls}` }), text);
  const events = s.events;
  const picker =
    events.length > 1
      ? h(
          "select",
          { class: "event-pick", "aria-label": "Event", onchange: (e: Event) => void loadManifest((e.target as HTMLSelectElement).value) },
          ...events.map((e: LocalEventSummary) => h("option", { value: e.id, selected: e.id === selectedEvent }, `${e.title} — ${e.syncedFiles}/${e.totalFiles} files${e.ready ? "" : " (not ready)"}`)),
        )
      : events[0]
        ? h("span", { class: "small strong truncate", style: "max-width:320px" }, events[0].title)
        : null;
  return h(
    "header",
    { class: "ctl-top" },
    wordmark(s.receiver.deviceName ?? "Live control"),
    picker,
    h(
      "div",
      { class: "status-chips" },
      operator && operatorInfo ? h("button", { class: "status-chip pin-chip", title: "Pair a tablet (QR code)", onclick: () => setView("system") }, "PIN ", h("b", {}, operatorInfo.pin)) : null,
      chip(connected ? "on" : "off", connected ? "Receiver connected" : "Receiver offline — reconnecting…"),
      chip(d.connected ? (d.needsInteraction ? "warn" : "on") : "off", d.connected ? (d.needsInteraction ? "Display needs a click to enable sound" : "Display ready") : "Display not connected"),
      chip(s.receiver.platformOnline ? "on" : "warn", s.receiver.platformOnline ? "Platform online" : "Offline mode (local files)"),
      s.screens.some((x) => x.transitioning) ? chip("on", "Transition playing…") : null,
    ),
  );
}

/** A red banner for every screen showing the holding screen, each with its own Return button. */
function holdBanners(s: ReceiverState) {
  const list = (s.screens ?? []).length ? s.screens : [{ id: null as string | null, label: "", holding: s.holding }];
  const multi = (s.screens ?? []).length > 1;
  return list
    .filter((x) => x.holding.active)
    .map((x) =>
      h(
        "div",
        { class: "hold-banner", role: "status" },
        ic(SquareStack),
        h("span", { class: "grow" }, multi ? `${x.label}: holding screen is on` : "Holding screen is on", x.holding.message ? h("span", { class: "msg" }, ` — “${x.holding.message}”`) : null),
        btn("Return to event", multi && x.id ? { type: "RETURN_TO_EVENT", screen: x.id } : { type: "RETURN_TO_EVENT" }, "", false, Undo2),
      ),
    );
}

function viewSwitch() {
  const b = (v: View, label: string) => h("button", { "aria-pressed": String(view === v || (v === "program" && view === "stage")), onclick: () => setView(v) }, label);
  return h("div", { class: "seg view-switch", role: "group", "aria-label": "View" }, b("program", "Program"), b("system", "System"));
}

function tabBar() {
  const b = (v: View, label: string, icon: IconNode) => h("button", { "aria-pressed": String(view === v), onclick: () => setView(v) }, ic(icon), label);
  return h("nav", { class: "ctl-tabs", "aria-label": "Sections" }, b("stage", "Stage", MonitorPlay), b("program", "Program", ListOrdered), b("system", "System", Settings2));
}

/** What the projector shows, and the controls that fit it. */
function stageCard(s: ReceiverState) {
  const v = screenView(s);
  const c = v.current;
  const d = { connected: v.connected };
  const held = v.holding;
  const t = s.timer;
  const children: (Node | null)[] = [];

  const monitorCls = held.active ? "holding" : !d.connected ? "off" : "";
  const tag = held.active ? "Holding" : !d.connected ? "No display" : c ? "On screen" : "Event screen";
  const paged = c ? c.pageCount !== null : false;
  const media = c ? c.category === "video" || c.category === "audio" : false;
  const detail = c
    ? [
        paged ? `${c.category === "image" ? "Image" : c.category === "presentation" ? "Slide" : "Page"} ${c.page}/${c.pageCount}` : "",
        media || c.category === "image" ? c.playback : "",
        c.zoom !== null && c.zoom !== "fit" ? `zoom ${Math.round(c.zoom * 100)}%` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  children.push(
    h(
      "div",
      { class: `monitor ${monitorCls}` },
      h("span", { class: "tag" }, h("span", { class: `dot ${d.connected ? "on" : "off"}` }), tag),
      t && timerShownOn(t, v.id) ? h("span", { class: "monitor-timer", "data-timer": "" }, timerText(t).text) : null,
      h("div", { class: "now-title" }, held.active ? held.message || "Holding screen" : c ? c.name : d.connected ? "Nothing open" : "Display not connected"),
      h("div", { class: "sub" }, held.active ? (c ? `Behind it: ${c.name}` : "") : c ? detail : d.connected ? "Showing the event screen" : "Start the presentation viewer on this computer"),
      c?.error ? h("div", { class: "monitor-error" }, c.error) : null,
    ),
  );

  if (c) {
    if (media) {
      const seek = h("input", { type: "range", min: "0", max: String(c.duration ?? 0), step: "1", value: String(c.position ?? 0), "aria-label": "Position" }) as HTMLInputElement;
      seek.addEventListener("change", () => sendCommand({ type: "SEEK", position: Number(seek.value) }, "Seek"));
      const vol = h("input", { type: "range", min: "0", max: "1", step: "0.05", value: String(c.volume ?? 1), "aria-label": "Volume" }) as HTMLInputElement;
      vol.addEventListener("change", () => sendCommand({ type: "SET_VOLUME", volume: Number(vol.value) }, "Volume"));
      children.push(
        h("div", { class: "stack-sm" }, seek, h("div", { class: "media-time" }, h("span", {}, fmtTime(c.position)), h("span", {}, fmtTime(c.duration)))),
        h("div", { class: "row-nowrap" }, h("span", { class: "muted", style: "display:flex" }, ic(Volume2)), vol, h("span", { class: "xsmall muted mono", style: "width:40px;text-align:right" }, `${Math.round((c.volume ?? 1) * 100)}%`)),
      );
    }
    const transport: Node[] = [];
    if (media) {
      transport.push(
        h(
          "div",
          { class: "transport-pair" },
          btn("10 s", { type: "PREVIOUS" }, "", false, Rewind),
          c.playback === "playing" ? btn("Pause", { type: "PAUSE" }, "btn-primary", false, Pause) : btn("Play", { type: "PLAY" }, "btn-primary", false, Play),
        ),
        btn("Stop", { type: "STOP" }, "", false, Square),
        btn("10 s", { type: "NEXT" }, "", false, FastForward, true),
      );
    } else if (paged) {
      transport.push(
        h(
          "div",
          { class: "transport-pair" },
          btn("Previous", { type: "PREVIOUS" }, "", (c.page ?? 1) <= 1 && c.category !== "image", ChevronLeft),
          btn("Next", { type: "NEXT" }, "btn-primary", (c.page ?? 1) >= (c.pageCount ?? 1) && c.category !== "image", ChevronRight, true),
        ),
      );
      if (c.category === "image" && (c.pageCount ?? 0) > 1) {
        transport.push(c.playback === "playing" ? btn("Stop slideshow", { type: "PAUSE" }, "", false, Pause) : btn("Slideshow", { type: "PLAY" }, "", false, Play));
      }
    }
    if (c.category === "web_content") {
      transport.push(
        h("div", { class: "transport-pair" }, btn("Back / up", { type: "PREVIOUS" }, "", false, ChevronLeft), btn("Next / down", { type: "NEXT" }, "btn-primary", false, ChevronRight, true)),
        btn("Reload", { type: "STOP" }, "", false, RotateCw),
      );
    }
    if (c.category === "image" || c.category === "document" || c.category === "web_content" || c.category === "presentation") {
      const z = typeof c.zoom === "number" ? c.zoom : 1;
      transport.push(
        btn("Zoom out", { type: "SET_ZOOM", zoom: Math.max(0.25, Math.round((z - 0.25) * 100) / 100) }, "btn-sm", false, ZoomOut),
        btn("Fit", { type: "SET_ZOOM", zoom: "fit" }, "btn-sm", false, Maximize),
        btn("Zoom in", { type: "SET_ZOOM", zoom: Math.min(8, Math.round((z + 0.25) * 100) / 100) }, "btn-sm", false, ZoomIn),
      );
    }
    transport.push(btn("Close", { type: "CLOSE_FILE" }, "btn-ghost btn-sm", false, X));
    children.push(h("div", { class: "transport" }, ...transport));
  } else if (d.connected) {
    children.push(h("p", { class: "muted small" }, "Choose a file in the program to show it on screen."));
  }
  return card({}, cardHead(Monitor, v.multi ? v.label : "Screen"), ...children);
}

function holdingCard(s: ReceiverState) {
  const v = screenView(s);
  if (v.holding.active) return null; // shown as the banner across the top
  const msg = h("input", { type: "text", placeholder: "Optional message (e.g. We will be right back)", maxlength: "200" }) as HTMLInputElement;
  return card(
    {},
    cardHead(SquareStack, v.multi ? `Holding screen · ${v.label}` : "Holding screen"),
    h("div", { class: "row-nowrap" }, msg),
    h(
      "button",
      { class: "btn-danger btn-block", disabled: !connected, onclick: () => sendCommand(forScreen({ type: "SHOW_HOLDING_SCREEN", message: msg.value.trim() || undefined }), "Holding screen") },
      ic(SquareStack),
      "Show holding screen",
    ),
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
  const v = screenView(s);
  const shownHere = timerShownOn(t, v.id);
  const shownOn = (s.screens ?? []).filter((x) => t.screens?.includes(x.id));
  const badgeText = !t.visible ? "Hidden from the projector" : v.multi ? `On ${shownOn.map((x) => x.label).join(", ") || "the projector"}` : "On the projector";
  const { ms, text } = timerText(t);
  const minutes = h("input", { type: "text", class: "min-input", inputmode: "decimal", placeholder: "Minutes", maxlength: "5", value: timerMinutes, "aria-label": "Minutes" }) as HTMLInputElement;
  minutes.addEventListener("input", () => (timerMinutes = minutes.value));
  const setCustom = () => {
    const m = Number(minutes.value.replace(",", "."));
    if (!(m > 0) || m * 60 > 24 * 3600) return toast("Enter a length in minutes (up to 24 hours)");
    timerMinutes = "";
    sendCommand(timerCmd("SET", { seconds: Math.round(m * 60) }), "Timer length");
  };
  minutes.addEventListener("keydown", (e) => e.key === "Enter" && setCustom());
  const label = h("input", { type: "text", placeholder: "Title above the timer (optional)", maxlength: "80", value: timerLabel ?? t.label ?? "", style: "flex:1;min-width:0" }) as HTMLInputElement;
  label.addEventListener("input", () => (timerLabel = label.value));
  const applyLabel = () => {
    timerLabel = null;
    sendCommand(timerCmd("UPDATE", { label: label.value }), "Timer title");
  };
  label.addEventListener("keydown", (e) => e.key === "Enter" && applyLabel());
  const cornerIcons = { "top-left": ArrowUpLeft, "top-right": ArrowUpRight, "bottom-left": ArrowDownLeft, "bottom-right": ArrowDownRight } as const;
  const cornerPick = h(
    "div",
    { class: "corner-pick", role: "group", "aria-label": "Timer corner" },
    ...TIMER_CORNERS.map((c) =>
      h(
        "button",
        { "aria-pressed": String((t.corner ?? "top-right") === c), "aria-label": c.replace("-", " "), title: c.replace("-", " "), disabled: !connected, onclick: () => sendCommand(timerCmd("UPDATE", { corner: c }), "Timer corner") },
        ic(cornerIcons[c]),
      ),
    ),
  );
  const styleBtn = (style: TimerState["style"], txt: string) =>
    h("button", { disabled: !connected, "aria-pressed": String(t.style === style), onclick: () => sendCommand(timerCmd("UPDATE", { style }), "Timer style") }, txt);

  return card(
    { class: t.visible ? "timer-on" : "", "data-testid": "timer-card" },
    cardHead(
      TimerIcon,
      "Stage timer",
      h("span", { class: `badge ${t.visible ? "badge-live" : "no-dot"}`, "data-testid": "timer-visibility" }, badgeText),
    ),
    h(
      "div",
      { class: "spread", style: "align-items:flex-end" },
      h("div", {}, t.label ? h("div", { class: "muted small" }, t.label) : null, h("div", { class: `timer-big ${ms <= -1000 ? "timer-over" : ms <= 60_000 ? "timer-ending" : ""}`, "data-timer": "" }, text)),
      h("div", { class: "muted small", "data-timer-state": "" }, timerStatus(t, ms)),
    ),
    h(
      "div",
      { class: "grid-4" },
      t.running ? btn("Pause", timerCmd("PAUSE"), "", false, Pause) : btn("Start", timerCmd("START"), "btn-primary", false, Play),
      btn("Reset", timerCmd("RESET"), "", false, RotateCcw),
      btn("− 1 min", timerCmd("ADJUST", { seconds: -60 })),
      btn("+ 1 min", timerCmd("ADJUST", { seconds: 60 })),
    ),
    h(
      "div",
      { class: "chips-row" },
      ...[5, 10, 15, 20, 30, 45].map((m) => btn(`${m} min`, timerCmd("SET", { seconds: m * 60 }), `btn-sm ${t.durationSeconds === m * 60 ? "is-active" : ""}`)),
      minutes,
      h("button", { class: "btn-sm", disabled: !connected, onclick: setCustom }, "Set"),
    ),
    h("div", { class: "row-nowrap" }, label, h("button", { class: "btn-sm", disabled: !connected, onclick: applyLabel }, "Apply")),
    h(
      "div",
      { class: "spread" },
      shownHere
        ? btn(v.multi ? `Hide from ${v.label}` : "Hide from projector", timerCmd("HIDE"), "", false, EyeOff)
        : btn(v.multi ? `Show on ${v.label}` : "Show on projector", timerCmd("SHOW"), "btn-primary", false, Eye),
      h("div", { class: "row" }, t.style === "corner" ? cornerPick : null, h("div", { class: "seg", role: "group", "aria-label": "Timer style" }, styleBtn("corner", "Corner"), styleBtn("full", "Full screen"))),
    ),
    h("p", { class: "xsmall muted" }, "The timer keeps running while hidden. It does not appear over live websites."),
  );
}

// ------------------------------------------------------------------ program

function programCard(s: ReceiverState) {
  const body: Node[] = [];
  if (!s.events.length) {
    body.push(
      h(
        "div",
        { class: "empty" },
        ic(CalendarX),
        h("strong", {}, s.receiver.platformConfigured ? "No events on this computer yet" : "The presentation computer hasn't joined an event yet"),
        h("span", {}, s.receiver.platformConfigured ? "The event's files download automatically when online." : "Join an event from the desktop app on the presentation computer."),
      ),
    );
  }
  if (manifest && manifest.event.id === selectedEvent) {
    const fileById = new Map(manifest.files.map((f) => [f.fileId, f]));
    const fileButton = (f: ManifestFile, itemId?: string) => {
      const ok = manifest!.local.files[f.fileId]?.status === "synced";
      const v = screenView(s);
      const active = v.current?.fileId === f.fileId;
      // Shown on another screen (several screens): its number on the button.
      const elsewhere = v.multi ? (s.screens ?? []).find((x) => x.id !== v.id && x.current?.fileId === f.fileId) : undefined;
      return h(
        "button",
        {
          class: `file-btn ${active ? "active" : ""} ${ok ? "" : "missing"}`,
          disabled: !connected || !ok,
          title: ok ? "" : "Not available locally",
          onclick: () =>
            sendCommand(
              forScreen({ type: "OPEN_FILE", eventId: manifest!.event.id, fileId: f.fileId, itemId, autoplay: itemId ? f.category === "video" || f.category === "audio" : undefined }),
              `Open ${f.displayName}`,
            ),
        },
        h("span", { class: "ficon" }, ic(active ? Monitor : ok ? fileIcon(f.category, f.mimeType) : AlertTriangle)),
        h("span", { class: "label" }, f.displayName),
        elsewhere ? h("span", { class: "screen-tag", title: `On ${elsewhere.label}` }, String(elsewhere.number)) : null,
      );
    };
    const list = h("div", { class: "program-list" });
    for (const item of manifest.items) {
      const files = item.fileIds.map((id) => fileById.get(id)).filter((f): f is ManifestFile => !!f);
      const hasCurrent = files.some((f) => (s.screens?.length ? s.screens.some((x) => x.current?.fileId === f.fileId) : f.fileId === s.current?.fileId));
      list.append(
        h(
          "div",
          { class: `item prog-item ${hasCurrent ? "has-current" : ""}` },
          h("div", { class: "prog-time" }, new Date(item.plannedStart).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })),
          h(
            "div",
            { style: "min-width:0" },
            h("strong", {}, item.title),
            files.length ? h("div", { class: "files" }, ...files.map((f) => fileButton(f, item.id))) : h("div", { class: "muted small" }, "No files"),
          ),
        ),
      );
    }
    const unassigned = manifest.files.filter((f) => !manifest!.items.some((i) => i.fileIds.includes(f.fileId)));
    if (unassigned.length) {
      list.append(
        h(
          "div",
          { class: "item prog-item" },
          h("div", { class: "prog-time" }, "—"),
          h("div", { style: "min-width:0" }, h("strong", { class: "muted" }, "Other event files"), h("div", { class: "files" }, ...unassigned.map((f) => fileButton(f)))),
        ),
      );
    }
    body.push(list);
  }
  return card({}, cardHead(ListOrdered, "Program", manifest && selectedEvent ? h("span", { class: "muted small" }, manifest.event.title) : null), ...body);
}

// ------------------------------------------------------------------ system

/** Sync with the platform: automatic (on platform changes, on reconnect, periodically) and manual. */
function syncCard(s: ReceiverState) {
  const r = s.receiver;
  if (!r.platformConfigured) {
    return card(
      {},
      cardHead(CloudOff, "Platform sync"),
      h("p", { class: "small muted" }, "Offline-only mode: this presentation computer is not connected to a platform, so it shows the files already stored on it."),
    );
  }
  return card(
    { "data-testid": "sync-card" },
    cardHead(RefreshCw, "Platform sync", h("button", { class: "btn-sm", disabled: !connected || r.syncing, onclick: () => void syncNow() }, ic(RefreshCw), r.syncing ? "Syncing…" : "Sync now")),
    h("strong", {}, r.syncing ? "Syncing with the platform…" : `Last synced ${clock(r.lastSyncAt)}`),
    h("span", { class: "small muted" }, r.platformOnline ? "Updates arrive automatically when files change on the platform." : "Platform unreachable — showing the files already on this computer; syncs when the connection returns."),
    r.syncError ? h("div", { class: "error" }, ic(AlertCircle), h("span", {}, `Last sync problem: ${r.syncError}`)) : null,
  );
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
  const line = (ok: boolean | null, text: string) => h("div", { class: "check-line" }, h("span", { class: `dot ${ok === null ? "warn" : ok ? "on" : "off"}` }), text);
  return card(
    {},
    cardHead(ShieldCheck, "Readiness", h("button", { class: "btn-sm", disabled: verifying, onclick: () => void runReadiness() }, verifying ? "Checking files…" : r ? "Check again" : "Check readiness")),
    ready === null
      ? h("p", { class: "muted small" }, "Verifies every file on this computer against its checksum. Works offline.")
      : h("div", { class: ready ? "alert alert-ok" : "error" }, ic(ready ? CheckCircle2 : XCircle), h("strong", {}, ready ? "Ready to start" : "Not ready")),
    ...rows.map(([ok, text]) => line(ok, text)),
    r ? line(!problems.length, problems.length ? `${problems.length} file problem(s):` : `All ${r.files.length} files present and verified`) : null,
    ...problems.map((f) => h("div", { class: "small muted", style: "padding-left:18px" }, `${f.displayName}: ${f.status}${f.required ? "" : " (not assigned to an item)"}`)),
  );
}

async function newPin() {
  if (!confirm("Make a new PIN? The current PIN and QR code stop working. Paired tablets stay paired.")) return;
  try {
    const res = await fetch("/api/operator/pin", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    operatorInfo = await res.json();
    toast("New PIN ready", true);
  } catch (err) {
    toast(`Could not make a new PIN: ${(err as Error).message}`);
  }
  render();
}

/** Desktop app: QR code (scan with the tablet's camera), address and PIN for pairing. */
function operatorCard() {
  if (!operator || !operatorInfo) return null;
  const qrs = operatorInfo.qr ?? [];
  const sel = qrs[Math.min(qrIndex, qrs.length - 1)];
  const qrBox = h("div", { class: "qr", "data-testid": "pair-qr", role: "img", "aria-label": sel ? `QR code for ${sel.url}` : "QR code" });
  if (sel) qrBox.innerHTML = sel.svg;
  return card(
    {},
    cardHead(TabletSmartphone, "Pair a tablet", h("button", { class: "btn-sm btn-ghost", onclick: () => void newPin() }, ic(RefreshCw), "New PIN")),
    h(
      "div",
      { class: "pair-grid" },
      sel ? qrBox : null,
      h(
        "div",
        { class: "stack" },
        h("p", { class: "small text-2" }, "Scan with the tablet's camera (same Wi-Fi as this computer), then tap Pair. Or open the address and enter the PIN."),
        qrs.length > 1
          ? h("div", { class: "seg", role: "group", "aria-label": "Network address" }, ...qrs.map((q, i) => h("button", { "aria-pressed": String(i === qrIndex), onclick: () => ((qrIndex = i), render()) }, new URL(q.url).hostname)))
          : null,
        h("strong", { class: "code" }, sel?.url ?? operatorInfo.controlUrls[0] ?? ""),
        h("div", {}, h("div", { class: "eyebrow" }, "PIN"), h("div", { class: "pin" }, operatorInfo.pin)),
      ),
    ),
  );
}

const fmtSize = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
let purging: string | null = null;

async function purge(e: LocalEventSummary) {
  if (!confirm(`Remove the files of “${e.title}” from this computer?\n\n${e.totalFiles} file(s), ${fmtSize(e.sizeBytes)}. The files stay on the platform. They are not downloaded again unless the event is reopened.`)) return;
  purging = e.id;
  render();
  try {
    const res = await fetch(`/api/events/${e.id}/purge`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    if (selectedEvent === e.id) {
      selectedEvent = null;
      manifest = null;
    }
    toast(`Removed “${e.title}” from this computer`, true);
  } catch (err) {
    toast((err as Error).message);
  } finally {
    purging = null;
    render();
  }
}

/** Desktop app only: events stored on this computer; completed ones can be removed. */
function storageCard(s: ReceiverState) {
  if (!operator) return null;
  const rows = s.events.map((e) => {
    const done = PURGEABLE_EVENT_STATUSES.includes(e.status);
    return h(
      "div",
      { class: "stored-row", "data-testid": "stored-event" },
      h(
        "div",
        { style: "min-width:0" },
        h("div", { class: "strong truncate" }, e.title),
        h("div", { class: "xsmall muted" }, `${e.totalFiles} file${e.totalFiles === 1 ? "" : "s"} · ${fmtSize(e.sizeBytes)} · ${new Date(e.startsAt).toLocaleDateString()}`),
      ),
      h("span", { class: `badge ${done ? "badge-ok" : "no-dot"}` }, e.status.replace("_", " ").replace(/^./, (c) => c.toUpperCase())),
      h(
        "button",
        {
          class: "btn-sm btn-danger",
          disabled: !done || purging !== null || !s.receiver.platformOnline,
          title: !done ? "Available once the event is marked Completed on the platform" : !s.receiver.platformOnline ? "Needs a connection to the platform" : "",
          onclick: () => void purge(e),
        },
        ic(Trash2),
        purging === e.id ? "Removing…" : "Remove files",
      ),
    );
  });
  return card(
    { "data-testid": "storage-card" },
    cardHead(HardDrive, "Stored on this computer"),
    h("p", { class: "small muted" }, "Files can be removed once the event is marked Completed on the platform. The platform keeps every file."),
    rows.length ? h("div", { class: "stored-list" }, ...rows) : h("p", { class: "small muted" }, "No events stored."),
  );
}

async function screenApi(path: string, body?: unknown) {
  try {
    const res = await fetch(`/api/screens/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  } catch (err) {
    toast((err as Error).message);
  }
}

/** Desktop app: each presentation screen's name and fit mode (for LED walls and odd shapes); Identify. */
function screensCard(s: ReceiverState) {
  if (!operator || !(s.screens ?? []).length) return null;
  const fits: [ScreenFit, string, string][] = [
    ["contain", "Fit", "Whole content visible, bars where the shape differs"],
    ["cover", "Fill", "Fills the screen, crops the edges"],
    ["stretch", "Stretch", "Fills the screen, distorts the content"],
  ];
  return card(
    { "data-testid": "screens-card" },
    cardHead(MonitorPlay, "Screens", h("button", { class: "btn-sm", onclick: () => void screenApi("identify") }, ic(Hash), "Identify")),
    h("p", { class: "small muted" }, "Each screen shows its own content: pick it above the stage controls. Fit decides how content meets a screen of a different shape, such as a wide LED wall."),
    ...s.screens.map((x) => {
      const name = h("input", { type: "text", value: x.label, maxlength: "60", "aria-label": `Name of screen ${x.number}` }) as HTMLInputElement;
      const save = () => name.value.trim() !== x.label && void screenApi(encodeURIComponent(x.id), { label: name.value });
      name.addEventListener("blur", save);
      name.addEventListener("keydown", (e) => e.key === "Enter" && name.blur());
      return h(
        "div",
        { class: "screen-row", "data-testid": "screen-row" },
        h("span", { class: "screen-num" }, String(x.number)),
        h(
          "div",
          { class: "stack-sm", style: "min-width:0" },
          name,
          h("span", { class: "xsmall muted" }, [x.connected ? "Connected" : "Not connected", x.width ? `${x.width}×${x.height}` : ""].filter(Boolean).join(" · ")),
        ),
        h(
          "div",
          { class: "seg", role: "group", "aria-label": `Fit on screen ${x.number}` },
          ...fits.map(([f, label, title]) => h("button", { "aria-pressed": String(x.fit === f), title, onclick: () => void screenApi(encodeURIComponent(x.id), { fit: f }) }, label)),
        ),
      );
    }),
  );
}

function systemView(s: ReceiverState) {
  return h(
    "div",
    { class: "stack" },
    operator ? joinCard(s) : null,
    operatorCard(),
    screensCard(s),
    syncCard(s),
    readinessCard(s),
    storageCard(s),
    card(
      {},
      cardHead(TabletSmartphone, "This device"),
      h(
        "div",
        { class: "spread" },
        h("span", { class: "small strong" }, "Appearance"),
        h(
          "div",
          { class: "seg", role: "group", "aria-label": "Appearance" },
          ...(["light", "dark", "auto"] as const).map((t) =>
            h("button", { "aria-pressed": String(theme === t), onclick: () => setTheme(t) }, t === "dark" ? "Dark" : t === "light" ? "Light" : "Auto"),
          ),
        ),
      ),
      h("p", { class: "small muted" }, "To unpair this device, ask an administrator: Admin → Presentation computers on the platform."),
    ),
  );
}

// ------------------------------------------------------------------ render

/** Re-rendering while a slider is dragged would snap it back (state arrives several times a second during playback). */
let dragging = false;
document.addEventListener("pointerdown", (e) => {
  if (e.target instanceof HTMLInputElement && e.target.type === "range") dragging = true;
});
document.addEventListener("pointerup", () => {
  if (!dragging) return;
  dragging = false;
  setTimeout(render, 0); // after the slider's change event
});

function render() {
  if (!token) {
    app.replaceChildren(pairView());
    return;
  }
  if (!state) {
    app.replaceChildren(h("div", { class: "pair" }, h("div", { class: "row muted" }, h("span", { class: "spinner" }), "Connecting to the presentation computer…")));
    return;
  }
  if (joinViewActive()) {
    // Redrawn only when the join view's own state changes (not on every state broadcast).
    if (join.dirty || !app.querySelector(".join")) app.replaceChildren(joinView());
    join.dirty = false;
    return;
  }
  join.dirty = true;
  if (dragging) return;
  // Preserve focus/typing in inputs across re-renders.
  const active = document.activeElement;
  if (active instanceof HTMLInputElement && active.type === "text" && active.value) return;
  app.replaceChildren(
    h(
      "div",
      { class: "ctl", "data-view": view },
      topBar(state),
      ...holdBanners(state),
      h(
        "main",
        { class: "ctl-main" },
        h("div", { class: "ctl-left" }, viewSwitch(), view === "system" ? systemView(state) : programCard(state)),
        h("div", { class: "ctl-stage" }, screenSwitch(state), stageCard(state), holdingCard(state), timerCard(state)),
      ),
      tabBar(),
    ),
  );
}

render();
connect();
