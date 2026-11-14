"use client";

import type { SyncOp, SyncOpInput, SyncOpResult, SyncResultStatus } from "@resonance/shared";
import { outbox } from "./idb";

/**
 * Coordinator sync engine (one per tab).
 *
 * Changes that must work offline — item status, remarks, checklist ticks,
 * event status — are recorded as operations with the time they happened,
 * stored in IndexedDB first (so nothing is lost if the tab closes), shown
 * immediately through local projection, and sent to the platform as soon as
 * it is reachable: right away, on the browser's "online" event, and every
 * 15 seconds. The server applies each op once (opId) under the conflict
 * policy in packages/shared/src/offline.ts.
 */

export interface SyncNotice {
  opId: string;
  eventId: string;
  kind: string;
  status: Exclude<SyncResultStatus, "applied" | "duplicate">;
  message: string;
  at: number;
}

export interface SyncState {
  online: boolean;
  syncing: boolean;
  pending: number;
  notices: SyncNotice[];
  lastSyncAt: number | null;
  /** Bumped after every successful sync so views can reload. */
  revision: number;
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type NewOp = DistributiveOmit<SyncOpInput, "opId" | "occurredAt">;

const RETRY_MS = 15_000;
const BATCH = 200;
// crypto.randomUUID needs a secure context; tolerate plain-http LAN use too.
const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `op-${crypto.randomUUID()}`
    : `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

class SyncEngine {
  state: SyncState = { online: true, syncing: false, pending: 0, notices: [], lastSyncAt: null, revision: 0 };
  private listeners = new Set<() => void>();
  private seq = 0;
  private started = false;
  private flushAgain = false;

  start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    this.state.online = navigator.onLine;
    window.addEventListener("online", () => void this.flush());
    window.addEventListener("offline", () => this.set({ online: false }));
    setInterval(() => void this.flush(), RETRY_MS);
    void this.refreshPending().then(() => this.flush());
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<SyncState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  private async refreshPending() {
    this.set({ pending: (await outbox.all()).length });
  }

  /** Records an operation (persisted before anything else) and tries to sync it. */
  async submit(input: NewOp): Promise<SyncOp> {
    const op = { ...input, opId: newId(), occurredAt: new Date().toISOString() } as SyncOp;
    await outbox.put({ opId: op.opId, seq: Date.now() * 1000 + (this.seq++ % 1000), op: op as never });
    await this.refreshPending();
    void this.flush();
    return op;
  }

  async pendingOps(eventId?: string): Promise<SyncOp[]> {
    const all = (await outbox.all()).map((e) => e.op as unknown as SyncOp);
    return eventId ? all.filter((o) => o.eventId === eventId) : all;
  }

  /** Ask views to reload (after a direct, online-only API change). */
  bump() {
    this.set({ revision: this.state.revision + 1 });
  }

  dismissNotice(opId: string) {
    this.set({ notices: this.state.notices.filter((n) => n.opId !== opId) });
  }

  /** Marks the platform unreachable (a fetch elsewhere failed with a network error). */
  reportOffline() {
    if (this.state.online) this.set({ online: false });
  }

  async flush(): Promise<void> {
    if (this.state.syncing) {
      this.flushAgain = true;
      return;
    }
    const entries = await outbox.all();
    if (!entries.length) {
      // Still check reachability so the badge recovers after an outage.
      if (!this.state.online) await this.probe();
      return;
    }
    this.set({ syncing: true });
    try {
      for (let i = 0; i < entries.length; i += BATCH) {
        const batch = entries.slice(i, i + BATCH);
        const res = await fetch("/api/sync/ops", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify({ ops: batch.map((e) => e.op), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        });
        if (res.status === 401) {
          // Signed out: keep everything; it syncs after the next sign-in.
          this.set({ online: true });
          window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
          return;
        }
        if (res.status === 400) {
          // A malformed op would block the queue forever: set it aside visibly.
          const notices = batch.map((e) => this.notice(e.op as unknown as SyncOp, "rejected", "Could not be synchronised (invalid data)"));
          await outbox.remove(batch.map((e) => e.opId));
          this.set({ notices: [...this.state.notices, ...notices] });
          continue;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { results } = (await res.json()) as { results: SyncOpResult[] };
        const byId = new Map(batch.map((e) => [e.opId, e.op as unknown as SyncOp]));
        const notices = results
          .filter((r) => r.status === "superseded" || r.status === "merged" || r.status === "rejected")
          .map((r) => this.notice(byId.get(r.opId)!, r.status as SyncNotice["status"], r.message ?? r.status));
        await outbox.remove(results.map((r) => r.opId));
        this.set({ notices: [...this.state.notices, ...notices] });
      }
      this.set({ online: true, lastSyncAt: Date.now(), revision: this.state.revision + 1 });
    } catch {
      this.set({ online: false });
    } finally {
      this.set({ syncing: false });
      await this.refreshPending();
      if (this.flushAgain) {
        this.flushAgain = false;
        void this.flush();
      }
    }
  }

  private async probe() {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (res.ok) this.set({ online: true, revision: this.state.revision + 1 });
    } catch {
      /* still offline */
    }
  }

  private notice(op: SyncOp, status: SyncNotice["status"], message: string): SyncNotice {
    return { opId: op.opId, eventId: op.eventId, kind: op.kind, status, message, at: Date.now() };
  }
}

export const syncEngine = new SyncEngine();
