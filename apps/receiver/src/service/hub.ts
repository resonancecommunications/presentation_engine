import type { IncomingMessage } from "node:http";
import type { WebSocket } from "ws";
import {
  clientHelloSchema,
  COMMAND_TIMEOUT_MS,
  controllerMessageSchema,
  displayMessageSchema,
  applyTimer,
  type Command,
  type ReceiverState,
  type ServerMessage,
} from "@resonance/shared";
import type { LocalStore } from "../localStore.ts";
import type { PairingStore } from "./pairing.ts";
import { resolveLocalFile, resolvePlaylist } from "./localFiles.ts";
import { isLoopback } from "./net.ts";

/**
 * Connection hub for the LAN control channel.
 *
 * Roles (declared in the first "hello" message):
 *  - controller: tablet or operator console, authenticated by a paired token
 *  - display:    the fullscreen viewer; accepted only from this computer (loopback)
 *
 * Commands are acknowledged only after the display executed them. Duplicate
 * ids (client retries) are answered from a cache instead of executing twice.
 */

type Ack = Extract<ServerMessage, { type: "ack" }>;
/** Where an ack goes: a tablet's WebSocket or the platform relay. */
type Reply = (ack: Ack) => void;

interface Pending {
  reply: Reply;
  timer: NodeJS.Timeout;
}

const HELLO_TIMEOUT_MS = 5000;
const ACK_CACHE = 500;
const STATE_THROTTLE_MS = 200;

export class Hub {
  private controllers = new Set<WebSocket>();
  private display: WebSocket | null = null;
  private pending = new Map<string, Pending>();
  private acks = new Map<string, Ack>();
  private broadcastTimer: NodeJS.Timeout | null = null;
  /** Called whenever state changes (heartbeat snapshot, operator UI…). */
  onStateChange: (state: ReceiverState) => void = () => {};

  constructor(
    readonly state: ReceiverState,
    private readonly store: LocalStore,
    private readonly pairing: PairingStore,
    private readonly commandTimeoutMs = COMMAND_TIMEOUT_MS,
  ) {}

  get displayConnected(): boolean {
    return this.display !== null;
  }

  handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const helloTimer = setTimeout(() => ws.close(4000, "hello expected"), HELLO_TIMEOUT_MS);
    ws.once("message", (raw) => {
      clearTimeout(helloTimer);
      const hello = clientHelloSchema.safeParse(safeJson(raw.toString()));
      if (!hello.success) return ws.close(4001, "invalid hello");
      if (hello.data.role === "display") {
        if (!isLoopback(req.socket.remoteAddress)) return ws.close(4003, "display must run on this computer");
        this.attachDisplay(ws);
      } else {
        if (!this.pairing.verify(hello.data.token)) return ws.close(4003, "not paired");
        this.attachController(ws);
      }
    });
  }

  private attachController(ws: WebSocket) {
    this.controllers.add(ws);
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

  private attachDisplay(ws: WebSocket) {
    if (this.display) this.display.close(4002, "replaced by a newer display");
    this.display = ws;
    this.state.display.connected = true;
    send(ws, { type: "welcome", role: "display", state: this.state, serverTime: Date.now() });
    this.changed();
    ws.on("message", (raw) => this.onDisplayMessage(raw.toString()));
    ws.on("close", () => {
      if (this.display !== ws) return;
      this.display = null;
      this.state.display.connected = false;
      this.state.display.needsInteraction = false;
      this.state.current = null;
      for (const [id, p] of this.pending) this.finish(id, p, false, "Display disconnected");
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
    // The timer lives on the receiver: it keeps running while hidden or while
    // the display reconnects, so it is acknowledged here, not by the display.
    if (command.type === "TIMER") {
      const { type: _type, ...timerCommand } = command;
      const next = applyTimer(this.state.timer, timerCommand, Date.now());
      if (typeof next === "string") return this.reply(controller, id, false, next);
      this.state.timer = next;
      if (this.display) send(this.display, { type: "timer", timer: next });
      this.changed();
      return this.reply(controller, id, true, null);
    }

    // Holding screen state lives on the receiver so a reconnecting display restores it.
    if (command.type === "SHOW_HOLDING_SCREEN") {
      this.state.holding = { active: true, message: command.message?.trim() || null };
      this.changed();
    } else if (command.type === "RETURN_TO_EVENT") {
      this.state.holding = { active: false, message: null };
      this.changed();
    }

    if (!this.display) {
      const note =
        command.type === "SHOW_HOLDING_SCREEN" ? " — the holding screen will appear when it reconnects" : "";
      return this.reply(controller, id, false, `No display connected${note}`);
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
    }

    const timer = setTimeout(() => {
      const p = this.pending.get(id);
      if (p) this.finish(id, p, false, "Display did not respond in time");
    }, this.commandTimeoutMs);
    this.pending.set(id, { reply: controller, timer });
    send(this.display, { type: "execute", id, command, ...extra });
  }

  private onDisplayMessage(raw: string) {
    const parsed = displayMessageSchema.safeParse(safeJson(raw));
    if (!parsed.success) return;
    const msg = parsed.data;
    if (msg.type === "result") {
      const p = this.pending.get(msg.id);
      if (p) this.finish(msg.id, p, msg.ok, msg.error ?? null);
    } else {
      this.state.current = msg.current;
      if (msg.needsInteraction !== undefined) this.state.display.needsInteraction = msg.needsInteraction;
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
      for (const c of this.controllers) send(c, msg);
    }, STATE_THROTTLE_MS);
  }

  close(): void {
    if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
    for (const [, p] of this.pending) clearTimeout(p.timer);
    this.pending.clear();
    for (const c of this.controllers) c.close(1001, "receiver shutting down");
    this.display?.close(1001, "receiver shutting down");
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
