import type { RelayMessage } from "@resonance/shared";
import { isRevoked, type PlatformClient } from "../platformClient.ts";
import type { Hub } from "./hub.ts";
import type { PairingStore } from "./pairing.ts";
import type { Scheduler } from "./scheduler.ts";

/**
 * Platform relay client: keeps one outbound long-poll open to the platform and
 * executes what arrives — presentation commands from the coordinator's
 * workspace (through the same hub as tablet commands, so acks and retries
 * behave identically) and maintenance tasks (sync, verify). Nothing on the
 * venue network needs to accept inbound connections.
 */
export class RelayClient {
  private running = false;
  private abort = new AbortController();
  private loopDone: Promise<void> | null = null;

  constructor(
    private readonly client: PlatformClient,
    private readonly hub: Hub,
    private readonly scheduler: Scheduler,
    private readonly pairing: PairingStore,
    /** `recovered` = the relay was offline and has just reconnected. */
    private readonly onConnectivity: (online: boolean, recovered: boolean) => void = () => {},
    /** The platform refused this computer's token (revoked by an administrator). */
    private readonly onRevoked: () => void = () => {},
    /** This computer's live-control addresses on the venue network. */
    private readonly controlUrls: () => string[] = () => [],
  ) {}

  /** The relay's own view of connectivity (independent of heartbeats), reported on change only. */
  private lastOnline: boolean | null = null;
  private report(online: boolean) {
    if (this.lastOnline === online) return;
    const recovered = this.lastOnline === false && online;
    this.lastOnline = online;
    this.onConnectivity(online, recovered);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    this.loopDone = this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abort.abort();
    await this.loopDone?.catch(() => {});
  }

  private async loop() {
    let backoff = 1000;
    while (this.running) {
      try {
        const messages = await this.client.relayPoll(this.abort.signal);
        backoff = 1000;
        this.report(true);
        for (const m of messages) await this.handle(m);
      } catch (err) {
        if (!this.running) break;
        if (isRevoked(err)) {
          this.running = false;
          this.onRevoked();
          break;
        }
        this.report(false);
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  private async handle(m: RelayMessage) {
    if (m.kind === "command") {
      const ack = await this.hub.executeRemote(m.id, m.command);
      await this.client.relayResult({ id: m.id, ok: ack.ok, error: ack.error }).catch(() => {});
      return;
    }
    if (m.kind === "unpair") {
      const ok = await this.pairing.revoke(m.controllerId);
      if (ok) this.hub.disconnectController(m.controllerId);
      void this.scheduler.heartbeat(); // the admin's list updates right away
      await this.client.relayResult({ id: m.id, ok, error: ok ? null : "This tablet is no longer paired" }).catch(() => {});
      return;
    }
    if (m.kind === "pair_link") {
      // A browser from the workspace: pair it right away (it opens live control signed in).
      const token = m.browser ? await this.pairing.issueForBrowser(m.browser.name, m.browser.id) : undefined;
      if (token) void this.scheduler.heartbeat(); // the admin's list of paired devices updates
      await this.client.relayResult({ id: m.id, ok: true, error: null, pairLink: { pin: this.pairing.pin, controlUrls: this.controlUrls(), ...(token ? { token } : {}) } }).catch(() => {});
      return;
    }
    // Tasks can take minutes (large downloads, hashing): don't block commands.
    const job = m.task === "sync" ? this.scheduler.syncOne(m.eventId) : this.scheduler.verify(m.eventId);
    void job.catch((err) => console.error(`[receiver] relay task ${m.task} failed:`, (err as Error).message));
  }
}
