import type { IncomingMessage } from "node:http";
import type { WebSocket } from "ws";
import {
  clientHelloSchema,
  COMMAND_TIMEOUT_MS,
  controllerMessageSchema,
  displayMessageSchema,
  applyTimer,
  MAIN_SCREEN,
  type Command,
  type ReceiverState,
  type ScreenFit,
  type ScreenState,
  type ServerMessage,
} from "@resonance/shared";
import type { LocalStore } from "../localStore.ts";
import type { PairingStore } from "./pairing.ts";
import type { ScreenSettings } from "./screens.ts";
import { resolveLocalFile, resolvePlaylist, resolveTransition } from "./localFiles.ts";
import { isLoopback } from "./net.ts";

/**
 * Connection hub for the LAN control channel.
 *
 * Roles (declared in the first "hello" message):
 *  - controller: tablet or operator console, authenticated by a paired token
 *  - display:    a fullscreen viewer, one per presentation screen; accepted
 *                only from this computer (loopback)
 *
 * Each screen shows its own content. A command names its screen (`screen`);
 * without one it goes to the main screen (the first connected), so
 * single-screen clients keep working. Commands are acknowledged only after
 * the screen's display executed them. Duplicate ids (client retries) are
 * answered from a cache instead of executing twice.
 */

type Ack = Extract<ServerMessage, { type: "ack" }>;
/** Where an ack goes: a tablet's WebSocket or the platform relay. */
type Reply = (ack: Ack) => void;

interface Pending {
  reply: Reply;
  timer: NodeJS.Timeout;
  screen: string;
}

/** A presentation screen as the desktop shell reports it. */
export interface KnownScreen {
  id: string;
  label: string;
  width: number;
  height: number;
}

const HELLO_TIMEOUT_MS = 5000;
const ACK_CACHE = 500;
const STATE_THROTTLE_MS = 200;

export class Hub {
  /** Connected controllers → the paired controller id they authenticated as. */
  private controllers = new Map<WebSocket, string>();
  private displays = new Map<string, WebSocket>();
  private pending = new Map<string, Pending>();
  private acks = new Map<string, Ack>();
  private broadcastTimer: NodeJS.Timeout | null = null;
  /** Screen state by id (kept while a screen is unplugged, e.g. its holding screen). */
  private byId = new Map<string, ScreenState>();
  /** The program item each screen last showed: the transition video plays when it changes. */
  private lastItem = new Map<string, string>();
  /** Screens reported by the desktop shell, in order (null in plain-browser mode). */
  private known: KnownScreen[] | null = null;
  /** Called whenever state changes (heartbeat snapshot, operator UI…). */
  onStateChange: (state: ReceiverState) => void = () => {};

  constructor(
    readonly state: ReceiverState,
    private readonly store: LocalStore,
    private readonly pairing: PairingStore,
    private readonly commandTimeoutMs = COMMAND_TIMEOUT_MS,
    private readonly settings: ScreenSettings | null = null,
  ) {
    this.rebuildScreens();
  }

  get displayConnected(): boolean {
    return this.displays.size > 0;
  }

  /** The screen commands without a `screen` go to: the first connected one. */
  mainScreen(): string {
    const screens = this.state.screens;
    return (screens.find((s) => s.connected) ?? screens[0])?.id ?? MAIN_SCREEN;
  }

  // ---------------------------------------------------------------- screens

  /** The desktop shell's presentation screens, in display order (left to right). */
  setKnownScreens(screens: KnownScreen[] | null): void {
    this.known = screens;
    this.rebuildScreens();
    this.changed();
  }

  private screen(id: string): ScreenState {
    let s = this.byId.get(id);
    if (!s) {
      s = { id, number: 0, label: "", connected: false, current: null, holding: { active: false, message: null }, needsInteraction: false, fit: "contain", width: null, height: null };
      this.byId.set(id, s);
    }
    return s;
  }

  /** Recomputes order, numbers, labels and fit; mirrors the main screen into the legacy fields. */
  private rebuildScreens(): void {
    const ids = this.known ? this.known.map((k) => k.id) : [];
    for (const id of this.displays.keys()) if (!ids.includes(id)) ids.push(id);
    // A held screen that is not connected right now (e.g. before its display starts).
    for (const [id, s] of this.byId) if (!ids.includes(id) && s.holding.active && !this.known) ids.push(id);
    const screens = ids.map((id, i) => {
      const s = this.screen(id);
      const k = this.known?.find((x) => x.id === id);
      const setting = this.settings?.get(id) ?? {};
      s.number = i + 1;
      s.connected = this.displays.has(id);
      s.label = setting.label ?? (ids.length > 1 ? `Screen ${i + 1}` : "Projector");
      s.fit = setting.fit ?? "contain";
      s.width = k?.width ?? null;
      s.height = k?.height ?? null;
      return s;
    });
    this.state.screens = screens;
    this.mirrorMain();
    for (const [id, ws] of this.displays) send(ws, { type: "screen", screen: this.screen(id) });
  }

  /** Single-screen fields (older platform builds, the readiness checks) follow the main screen. */
  private mirrorMain(): void {
    const main = this.byId.get(this.mainScreen());
    this.state.display.connected = this.displays.size > 0;
    this.state.display.needsInteraction = this.state.screens.some((s) => s.connected && s.needsInteraction);
    this.state.current = main?.current ?? null;
    this.state.holding = main ? { ...main.holding } : { active: false, message: null };
  }

  /** Operator: label and fit mode for one screen (kept across restarts). */
  async updateScreen(id: string, patch: { label?: string; fit?: ScreenFit }): Promise<ScreenState> {
    if (!this.state.screens.some((s) => s.id === id)) throw new Error("Unknown screen");
    await this.settings?.set(id, { ...(patch.label !== undefined ? { label: patch.label.trim().slice(0, 60) } : {}), ...(patch.fit ? { fit: patch.fit } : {}) });
    this.rebuildScreens();
    this.changed();
    return this.screen(id);
  }

  /** Operator: every screen shows its number for a few seconds. */
  identifyScreens(): void {
    for (const ws of this.displays.values()) send(ws, { type: "identify" });
  }

  // ---------------------------------------------------------------- connections

  handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const helloTimer = setTimeout(() => ws.close(4000, "hello expected"), HELLO_TIMEOUT_MS);
    ws.once("message", (raw) => {
      clearTimeout(helloTimer);
      const hello = clientHelloSchema.safeParse(safeJson(raw.toString()));
      if (!hello.success) return ws.close(4001, "invalid hello");
      if (hello.data.role === "display") {
        if (!isLoopback(req.socket.remoteAddress)) return ws.close(4003, "display must run on this computer");
        this.attachDisplay(ws, hello.data.screen ?? MAIN_SCREEN);
      } else {
        const controllerId = this.pairing.identify(hello.data.token);
        if (!controllerId) return ws.close(4003, "not paired");
        this.attachController(ws, controllerId);
      }
    });
  }

  /** The computer left an event (or was removed): close that event's files wherever they are on screen. */
  async closeEvent(eventId: string): Promise<void> {
    const stamp = Date.now();
    await Promise.all(
      this.state.screens.filter((s) => s.current?.eventId === eventId).map((s) => this.executeRemote(`left-close-${s.id}-${stamp}`, { type: "CLOSE_FILE", screen: s.id })),
    );
  }

  /** This computer was revoked: close every file and holding screen on every screen. */
  async clearScreens(): Promise<void> {
    const stamp = Date.now();
    await Promise.all(
      this.state.screens.flatMap((s) => [
        ...(s.current ? [this.executeRemote(`revoked-close-${s.id}-${stamp}`, { type: "CLOSE_FILE", screen: s.id })] : []),
        ...(s.holding.active ? [this.executeRemote(`revoked-holding-${s.id}-${stamp}`, { type: "RETURN_TO_EVENT", screen: s.id })] : []),
      ]),
    );
  }

  /** Administrator unpaired a controller: close its live connections. */
  disconnectController(controllerId: string): void {
    for (const [ws, id] of this.controllers) if (id === controllerId) ws.close(4003, "unpaired by an administrator");
  }

  private attachController(ws: WebSocket, controllerId: string) {
    this.controllers.set(ws, controllerId);
    this.state.controllers = this.controllers.size;
    send(ws, { type: "welcome", role: "controller", state: this.state, serverTime: Date.now() });
    this.changed();
    ws.on("message", (raw) => void this.onControllerMessage(ws, raw.toString()));
    ws.on("close", () => {
      this.controllers.delete(ws);
      this.state.controllers = this.controllers.size;
      this.changed();
    });
  }

  private attachDisplay(ws: WebSocket, screenId: string) {
    this.displays.get(screenId)?.close(4002, "replaced by a newer display");
    this.displays.set(screenId, ws);
    this.rebuildScreens();
    send(ws, { type: "welcome", role: "display", state: this.state, serverTime: Date.now() });
    this.changed();
    ws.on("message", (raw) => this.onDisplayMessage(screenId, raw.toString()));
    ws.on("close", () => {
      if (this.displays.get(screenId) !== ws) return;
      this.displays.delete(screenId);
      const s = this.screen(screenId);
      s.needsInteraction = false;
      s.current = null;
      for (const [id, p] of this.pending) if (p.screen === screenId) this.finish(id, p, false, "Display disconnected");
      this.rebuildScreens();
      this.changed();
    });
  }

  private async onControllerMessage(ws: WebSocket, raw: string) {
    const parsed = controllerMessageSchema.safeParse(safeJson(raw));
    if (!parsed.success) {
      const id = (safeJson(raw) as { id?: unknown } | null)?.id;
      const message = parsed.error.issues[0]?.message ?? "Invalid command";
      if (typeof id === "string") send(ws, { type: "ack", id, ok: false, error: `Invalid command: ${message}` });
      else send(ws, { type: "error", message: `Invalid message: ${message}` });
      return;
    }
    const { id, command } = parsed.data;
    const cached = this.acks.get(id);
    if (cached) return send(ws, cached);
    if (this.pending.has(id)) return; // already in flight; its ack will follow
    await this.execute((ack) => send(ws, ack), id, command);
  }

  /** Executes a command that arrived through the platform relay. */
  executeRemote(id: string, command: Command): Promise<{ ok: boolean; error: string | null }> {
    const cached = this.acks.get(id);
    if (cached) return Promise.resolve({ ok: cached.ok, error: cached.error });
    return new Promise((resolve) => void this.execute((ack) => resolve({ ok: ack.ok, error: ack.error }), id, command));
  }

  private async execute(controller: Reply, id: string, command: Command) {
    if (command.screen && !this.state.screens.some((s) => s.id === command.screen)) {
      return this.reply(controller, id, false, "Unknown screen — it may have been disconnected");
    }
    const screenId = command.screen ?? this.mainScreen();
    const scr = this.screen(screenId);
    const named = this.state.screens.length > 1 ? `${scr.label}: ` : "";

    // The timer lives on the receiver: it keeps running while hidden or while
    // a display reconnects, so it is acknowledged here, not by a display.
    if (command.type === "TIMER") {
      const { type: _type, screen: _screen, ...timerCommand } = command;
      const next = applyTimer(this.state.timer, { ...timerCommand, screen: screenId }, Date.now());
      if (typeof next === "string") return this.reply(controller, id, false, next);
      this.state.timer = next;
      for (const ws of this.displays.values()) send(ws, { type: "timer", timer: next });
      this.changed();
      return this.reply(controller, id, true, null);
    }

    // Holding screen state lives on the receiver so a reconnecting display restores it.
    if (command.type === "SHOW_HOLDING_SCREEN") {
      scr.holding = { active: true, message: command.message?.trim() || null };
      this.rebuildScreens();
      this.changed();
    } else if (command.type === "RETURN_TO_EVENT") {
      scr.holding = { active: false, message: null };
      this.rebuildScreens();
      this.changed();
    }

    const display = this.displays.get(screenId);
    if (!display) {
      const note = command.type === "SHOW_HOLDING_SCREEN" ? " — the holding screen will appear when it reconnects" : "";
      return this.reply(controller, id, false, `${named}No display connected${note}`);
    }

    let extra: Partial<Extract<ServerMessage, { type: "execute" }>> = {};
    if (command.type === "OPEN_FILE") {
      try {
        const { file, manifest } = await resolveLocalFile(this.store, command.eventId, command.fileId, command.itemId ?? null);
        const playlist =
          command.itemId && file.category === "image" ? await resolvePlaylist(this.store, manifest, command.itemId) : [];
        extra = { file, playlist, event: { id: manifest.event.id, title: manifest.event.title } };
      } catch (err) {
        return this.reply(controller, id, false, (err as Error).message);
      }
      // Another program item on this screen: the event's transition video plays first (when it is stored here).
      if (command.itemId) {
        if (this.lastItem.get(screenId) !== command.itemId) {
          const t = await resolveTransition(this.store, command.eventId);
          if (t) extra.transition = { url: t.url, mimeType: t.mimeType };
        }
        this.lastItem.set(screenId, command.itemId);
      }
    }

    const timer = setTimeout(() => {
      const p = this.pending.get(id);
      if (p) this.finish(id, p, false, `${named}Display did not respond in time`);
    }, this.commandTimeoutMs);
    this.pending.set(id, { reply: controller, timer, screen: screenId });
    send(display, { type: "execute", id, command, ...extra });
  }

  private onDisplayMessage(screenId: string, raw: string) {
    const parsed = displayMessageSchema.safeParse(safeJson(raw));
    if (!parsed.success) return;
    const msg = parsed.data;
    if (msg.type === "result") {
      const p = this.pending.get(msg.id);
      if (p) this.finish(msg.id, p, msg.ok, msg.error ?? null);
    } else {
      const s = this.screen(screenId);
      s.current = msg.current;
      if (msg.needsInteraction !== undefined) s.needsInteraction = msg.needsInteraction;
      s.transitioning = msg.transitioning ?? false;
      this.mirrorMain();
      this.changed();
    }
  }

  private finish(id: string, p: Pending, ok: boolean, error: string | null) {
    clearTimeout(p.timer);
    this.pending.delete(id);
    this.reply(p.reply, id, ok, error);
  }

  private reply(reply: Reply, id: string, ok: boolean, error: string | null) {
    const ack: Ack = { type: "ack", id, ok, error };
    this.acks.set(id, ack);
    if (this.acks.size > ACK_CACHE) this.acks.delete(this.acks.keys().next().value!);
    reply(ack);
  }

  /** Throttled state broadcast to controllers (video position updates are frequent). */
  changed(): void {
    this.onStateChange(this.state);
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      const msg: ServerMessage = { type: "state", state: this.state, serverTime: Date.now() };
      for (const c of this.controllers.keys()) send(c, msg);
    }, STATE_THROTTLE_MS);
  }

  close(): void {
    if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
    for (const [, p] of this.pending) clearTimeout(p.timer);
    this.pending.clear();
    for (const c of this.controllers.keys()) c.close(1001, "receiver shutting down");
    for (const d of this.displays.values()) d.close(1001, "receiver shutting down");
  }
}

function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
