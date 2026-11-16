import type { ControllerInfo } from "./pairing.ts";
import { constants } from "node:fs";
import { access, mkdir, statfs } from "node:fs/promises";
import { PURGEABLE_EVENT_STATUSES, type LocalEventSummary, type ReceiverState, type ReceiverStorage } from "@resonance/shared";
import { LocalStore, statOrNull } from "../localStore.ts";
import { isRevoked, PlatformError, type PlatformClient } from "../platformClient.ts";
import { reportVerification, syncEvent, verifyEvent, type VerifyResult } from "../sync.ts";
import { RECEIVER_VERSION } from "../version.ts";

/** Free/total space and writability of the local event storage. */
export async function storageInfo(dataDir: string): Promise<ReceiverStorage> {
  let writable = false;
  try {
    await mkdir(dataDir, { recursive: true });
    await access(dataDir, constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  try {
    const s = await statfs(dataDir);
    return { dataDir, writable, freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
  } catch {
    return { dataDir, writable, freeBytes: null, totalBytes: null };
  }
}

/** A purge the receiver refused, with the HTTP status to answer. */
export class PurgeRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Background work while the receiver runs:
 *  - sync every assigned event periodically (and at start-up) when online
 *  - heartbeat to the platform (control URLs + status snapshot)
 * Everything tolerates being offline; local copies are never touched when the
 * platform is unreachable.
 */
export class Scheduler {
  private timers: NodeJS.Timeout[] = [];
  private syncing: Promise<void> | null = null;
  /** Serialises sync / verify work so two jobs never touch an event folder at once. */
  private chain: Promise<unknown> = Promise.resolve();
  private nudgeTimer: NodeJS.Timeout | null = null;
  private lastBeat = 0;
  /** Events the platform had this computer on at the last sync. */
  assigned: { id: string; title: string }[] = [];

  constructor(
    private readonly state: ReceiverState,
    private readonly store: LocalStore,
    private client: PlatformClient | null,
    private readonly changed: () => void,
    private readonly opts: { syncIntervalMs: number; heartbeatMs: number; controlUrls: () => string[]; paired?: () => ControllerInfo[];
      onRevoked?: (client: PlatformClient) => void;
      /** Close an event's files on screen before its folder is deleted. */
      closeEvent?: (eventId: string) => Promise<void>;
      /** The joined event is no longer assigned (left, or removed by staff): forget it. */
      onJoinedEventGone?: () => void;
    },
  ) {}

  async start(): Promise<void> {
    await this.refreshSummaries();
    if (!this.client) return;
    void this.heartbeat();
    void this.syncAll();
    this.timers.push(setInterval(() => void this.syncAll(), this.opts.syncIntervalMs));
    this.timers.push(setInterval(() => void this.heartbeat(), this.opts.heartbeatMs));
  }

  /** Connects to another platform (joined from the desktop app) without restarting. */
  async setClient(client: PlatformClient | null): Promise<void> {
    this.stop();
    this.client = client;
    await this.start();
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  /** One event, on request (relay task). */
  syncOne(eventId: string): Promise<void> {
    if (!this.client) return Promise.resolve();
    const client = this.client;
    return this.exclusive(async () => {
      try {
        await syncEvent(client, this.store, eventId);
      } catch (err) {
        // No longer on this event (left or removed): a full sync tidies up.
        if (err instanceof PlatformError && (err.status === 403 || err.status === 404)) {
          void this.syncAll();
          return;
        }
        throw err;
      }
      await this.refreshSummaries();
      this.changed();
      void this.heartbeat();
    });
  }

  /**
   * Deletes local events this computer is no longer on (it left them or staff
   * removed it): the platform says so (403), or reports the event without
   * assigning it. Archived events keep their files (the operator purges them);
   * anything the platform cannot confirm (offline, unknown event) is kept.
   */
  private async removeUnassigned(client: PlatformClient, assigned: Set<string>): Promise<void> {
    for (const m of await this.store.listEvents()) {
      if (assigned.has(m.event.id)) continue;
      let gone = false;
      try {
        gone = (await client.getMyEvent(m.event.id)).status !== "archived";
      } catch (err) {
        gone = err instanceof PlatformError && err.status === 403;
      }
      if (!gone) continue;
      await this.opts.closeEvent?.(m.event.id).catch(() => {});
      await this.store.removeEvent(m.event.id);
      console.log(`[receiver] removed the files of “${m.event.title}”: this computer is no longer on that event`);
    }
  }

  /** Full SHA-256 verification of an event's local files; reported to the platform when online. */
  verify(eventId: string): Promise<VerifyResult> {
    return this.exclusive(async () => {
      const result = await verifyEvent(this.store, eventId);
      await this.refreshSummaries();
      this.changed();
      if (this.client) {
        await reportVerification(this.client, this.store, eventId).catch(() => {});
        void this.heartbeat();
      }
      return result;
    });
  }

  /**
   * Deletes an event's files from this computer, at the operator's request.
   * Allowed only when the platform confirms, right now, that the event is
   * completed (or archived): the decision belongs to the platform, so this
   * needs a connection. The platform is told the files are gone.
   */
  purgeEvent(eventId: string): Promise<void> {
    return this.exclusive(async () => {
      const manifest = await this.store.readManifest(eventId);
      if (!manifest) throw new PurgeRefused(404, "This event is not stored on this computer");
      if (!this.client) throw new PurgeRefused(409, "This computer is not connected to a platform, so it cannot confirm that the event is completed");
      let status: string;
      try {
        status = (await this.client.getMyEvent(eventId)).status;
      } catch (err) {
        throw new PurgeRefused(503, `Could not confirm the event with the platform (${(err as Error).message}). Try again when online.`);
      }
      if (!PURGEABLE_EVENT_STATUSES.includes(status)) {
        throw new PurgeRefused(409, `Files can be removed once the event is marked Completed on the platform (it is now ${status.replace("_", " ")})`);
      }
      if (this.state.current?.eventId === eventId) throw new PurgeRefused(409, "A file from this event is on screen. Close it first.");
      await this.store.purgeEvent(eventId, manifest.event.title);
      await this.client
        .reportSync({ eventId, revision: manifest.revision, files: manifest.files.map((f) => ({ fileId: f.fileId, version: f.version, status: "missing" as const })) })
        .catch(() => {});
      await this.refreshSummaries();
      this.changed();
      void this.heartbeat();
    });
  }

  /** This computer was revoked: deletes every event stored on it (after any running sync). */
  removeAllEvents(): Promise<void> {
    return this.exclusive(async () => {
      await this.store.removeAllEvents();
      await this.refreshSummaries();
      this.changed();
    });
  }

  /** A platform answer that means this computer was revoked (never "offline"). */
  private checkRevoked(client: PlatformClient, err: unknown): boolean {
    if (!isRevoked(err)) return false;
    this.opts.onRevoked?.(client);
    return true;
  }

  /** Heartbeat soon after a state change (throttled), so the workspace shows what is on screen. */
  nudgeHeartbeat(): void {
    if (!this.client || this.nudgeTimer) return;
    const wait = Math.max(0, 1500 - (Date.now() - this.lastBeat));
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      void this.heartbeat();
    }, wait);
  }

  /** Syncs all assigned events; concurrent calls share the running sync. */
  syncAll(): Promise<void> {
    this.syncing ??= this.exclusive(() => this.runSync()).finally(() => (this.syncing = null));
    return this.syncing;
  }

  private async runSync() {
    if (!this.client) return;
    const client = this.client;
    this.state.receiver.syncing = true;
    this.changed();
    try {
      const events = await this.client.listMyEvents();
      this.state.receiver.platformOnline = true;
      const assigned = new Set(events.map((e) => e.id));
      this.state.receiver.assignedEvents = events.length;
      this.assigned = events.map((e) => ({ id: e.id, title: e.title }));
      await this.removeUnassigned(client, assigned);
      const joined = this.state.receiver.joinedEvent;
      if (joined && !assigned.has(joined.id)) {
        this.state.receiver.joinedEvent = null;
        this.opts.onJoinedEventGone?.();
      }
      const errors: string[] = [];
      for (const e of events) {
        try {
          const r = await syncEvent(this.client, this.store, e.id);
          if (r.failed) errors.push(`${e.title}: ${r.failed} file(s) failed`);
        } catch (err) {
          errors.push(`${e.title}: ${(err as Error).message}`);
        }
      }
      this.state.receiver.syncError = errors.length ? errors.join("; ") : null;
      this.state.receiver.lastSyncAt = new Date().toISOString();
    } catch (err) {
      this.state.receiver.platformOnline = false;
      this.state.receiver.syncError = (err as Error).message;
      if (this.checkRevoked(client, err)) {
        this.state.receiver.syncing = false;
        return;
      }
    } finally {
      this.state.receiver.syncing = false;
    }
    await this.refreshSummaries();
    this.changed();
    void this.heartbeat(); // let the platform see fresh readiness right away
  }

  async heartbeat(): Promise<void> {
    if (!this.client) return;
    const client = this.client;
    this.lastBeat = Date.now();
    const s = this.state;
    try {
      await client.heartbeat({
        appVersion: RECEIVER_VERSION,
        controlUrls: this.opts.controlUrls(),
        status: {
          display: { connected: s.display.connected, needsInteraction: s.display.needsInteraction, screens: s.display.screens },
          current: s.current && {
            fileId: s.current.fileId,
            name: s.current.name,
            category: s.current.category,
            playback: s.current.playback,
            page: s.current.page,
            pageCount: s.current.pageCount,
          },
          holding: s.holding,
          // Every screen: what it shows, its holding screen, label and fit (multi-screen Live tab).
          screens: s.screens.map((x) => ({
            id: x.id,
            number: x.number,
            label: x.label,
            connected: x.connected,
            holding: x.holding,
            transitioning: x.transitioning ?? false,
            fit: x.fit,
            current: x.current && { fileId: x.current.fileId, name: x.current.name, category: x.current.category, playback: x.current.playback, page: x.current.page, pageCount: x.current.pageCount },
          })),
          timer: s.timer,
          events: s.events,
          controllers: s.controllers,
          // Paired tablets, so an administrator can unpair them from the platform.
          paired: this.opts.paired?.() ?? [],
          storage: await storageInfo(this.store.dataDir),
        },
      });
      if (!s.receiver.platformOnline) {
        s.receiver.platformOnline = true;
        this.changed();
      }
    } catch (err) {
      if (this.checkRevoked(client, err)) return;
      if (s.receiver.platformOnline) {
        s.receiver.platformOnline = false;
        this.changed();
      }
    }
  }

  /** Quick readiness summary from local manifests (existence + size; full hashing is `verify`). */
  async refreshSummaries(): Promise<void> {
    const manifests = await this.store.listEvents();
    const out: LocalEventSummary[] = [];
    for (const m of manifests) {
      let synced = 0;
      let sizeBytes = 0;
      let ready = true;
      for (const f of m.files) {
        const local = m.local.files[f.fileId];
        const st = await statOrNull(this.store.filePath(m.event.id, f));
        const ok = local?.status === "synced" && st?.size === f.sizeBytes;
        if (st) sizeBytes += st.size;
        if (ok) synced++;
        else if (f.required) ready = false;
      }
      out.push({
        id: m.event.id,
        title: m.event.title,
        startsAt: m.event.startsAt,
        revision: m.revision,
        syncedAt: m.local.syncedAt,
        totalFiles: m.files.length,
        syncedFiles: synced,
        ready,
        status: m.event.status,
        sizeBytes,
      });
    }
    this.state.events = out;
  }
}
