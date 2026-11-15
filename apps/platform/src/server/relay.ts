import { randomUUID } from "node:crypto";
import {
  RELAY_POLL_SECONDS,
  RELAY_RESULT_TIMEOUT_MS,
  type Command,
  type RelayMessage,
  type RelayResult,
  type RelayTask,
} from "@resonance/shared";
import { AppError } from "./errors";

/**
 * In-memory relay between coordinators (workspace) and presentation receivers.
 *
 * The receiver long-polls `GET /api/devices/relay`; commands queued for it are
 * returned immediately, otherwise the request is held up to 25 s. Results are
 * posted back and resolve the waiting coordinator request.
 *
 * Commands are never delivered late: one that is not executed within the
 * result timeout is removed from the queue and reported as failed. Tasks
 * (sync / verify) stay queued until the receiver collects them.
 *
 * State is per server process — the platform runs as a single instance (see
 * ARCHITECTURE). If it is ever scaled out, move this to Redis / Postgres NOTIFY.
 */

interface Channel {
  queue: RelayMessage[];
  waiter: ((msgs: RelayMessage[]) => void) | null;
  lastPollAt: number;
}

interface PendingResult {
  deviceId: string;
  resolve: (r: RelayResult) => void;
  timer: NodeJS.Timeout;
}

const CONNECTED_GRACE_MS = (RELAY_POLL_SECONDS + 15) * 1000;

export class RelayHub {
  private channels = new Map<string, Channel>();
  private pending = new Map<string, PendingResult>();

  private channel(deviceId: string): Channel {
    let ch = this.channels.get(deviceId);
    if (!ch) {
      ch = { queue: [], waiter: null, lastPollAt: 0 };
      this.channels.set(deviceId, ch);
    }
    return ch;
  }

  /** Receiver side: returns queued messages, waiting up to waitMs for new ones. */
  poll(deviceId: string, waitMs: number, signal?: AbortSignal): Promise<RelayMessage[]> {
    const ch = this.channel(deviceId);
    ch.lastPollAt = Date.now();
    ch.waiter?.([]); // a newer poll replaces an older one
    ch.waiter = null;
    if (ch.queue.length) return Promise.resolve(ch.queue.splice(0));
    return new Promise((resolve) => {
      const finish = (msgs: RelayMessage[]) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (ch.waiter === finish) ch.waiter = null;
        ch.lastPollAt = Date.now();
        resolve(msgs);
      };
      const onAbort = () => finish([]);
      const timer = setTimeout(() => finish([]), waitMs);
      signal?.addEventListener("abort", onAbort);
      ch.waiter = finish;
    });
  }

  /**
   * Ends a device's waiting poll and drops its queue (the device was revoked):
   * its next poll is refused, so it learns right away.
   */
  release(deviceId: string): void {
    const ch = this.channels.get(deviceId);
    if (!ch) return;
    ch.queue = [];
    ch.waiter?.([]);
    this.channels.delete(deviceId);
  }

  isConnected(deviceId: string): boolean {
    const ch = this.channels.get(deviceId);
    return !!ch && (ch.waiter !== null || Date.now() - ch.lastPollAt < CONNECTED_GRACE_MS);
  }

  private deliver(deviceId: string, msg: RelayMessage) {
    const ch = this.channel(deviceId);
    ch.queue.push(msg);
    if (ch.waiter) ch.waiter(ch.queue.splice(0));
  }

  /** Coordinator side: sends a presentation command and waits for the receiver's result. */
  sendCommand(deviceId: string, command: Command, timeoutMs = RELAY_RESULT_TIMEOUT_MS): Promise<RelayResult> {
    return this.request(deviceId, "relay", (id) => ({ id, kind: "command", command }), timeoutMs);
  }

  /** Administrator side: unpairs a tablet from the presentation computer and waits for the result. */
  sendUnpair(deviceId: string, controllerId: string, timeoutMs = RELAY_RESULT_TIMEOUT_MS): Promise<RelayResult> {
    return this.request(deviceId, "unpair", (id) => ({ id, kind: "unpair", controllerId }), timeoutMs);
  }

  /**
   * Live control from the workspace: the receiver's pairing PIN and addresses,
   * and a controller token when a browser is to be paired.
   */
  sendPairLink(deviceId: string, browser?: { name: string; id: string }, timeoutMs = RELAY_RESULT_TIMEOUT_MS): Promise<RelayResult> {
    return this.request(deviceId, "pair", (id) => ({ id, kind: "pair_link", ...(browser ? { browser } : {}) }), timeoutMs);
  }

  private request(deviceId: string, prefix: string, build: (id: string) => RelayMessage, timeoutMs: number): Promise<RelayResult> {
    if (!this.isConnected(deviceId)) {
      throw new AppError(
        409,
        "receiver_not_connected",
        "The presentation computer is not connected to the platform. Use live control on the venue network.",
      );
    }
    const id = `${prefix}-${randomUUID()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const ch = this.channels.get(deviceId);
        if (ch) ch.queue = ch.queue.filter((m) => m.id !== id); // never execute late
        resolve({ id, ok: false, error: "The presentation computer did not respond in time" });
      }, timeoutMs);
      this.pending.set(id, { deviceId, resolve, timer });
      this.deliver(deviceId, build(id));
    });
  }

  /** Queues a maintenance task (de-duplicated per device, task and event). */
  sendTask(deviceId: string, task: RelayTask, eventId: string): string {
    const ch = this.channel(deviceId);
    const dup = ch.queue.find((m) => m.kind === "task" && m.task === task && m.eventId === eventId);
    if (dup) return dup.id;
    const id = `task-${randomUUID()}`;
    this.deliver(deviceId, { id, kind: "task", task, eventId });
    return id;
  }

  /** Receiver posts a result; only the device the message was sent to may answer it. */
  resolve(deviceId: string, result: RelayResult): boolean {
    const p = this.pending.get(result.id);
    if (!p || p.deviceId !== deviceId) return false;
    clearTimeout(p.timer);
    this.pending.delete(result.id);
    p.resolve(result);
    return true;
  }
}

const holder = ((globalThis as Record<string, unknown>).__resonanceRelay ??= {}) as { hub?: RelayHub };
export function getRelay(): RelayHub {
  holder.hub ??= new RelayHub();
  return holder.hub;
}
export function resetRelayForTesting(): void {
  holder.hub = new RelayHub();
}
