import type { RelayMessage } from "@resonance/shared";
import type { PlatformClient } from "../platformClient.ts";
import type { Hub } from "./hub.ts";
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
    private readonly onConnectivity: (online: boolean) => void = () => {},
  ) {}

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
        this.onConnectivity(true);
        for (const m of messages) await this.handle(m);
      } catch {
        if (!this.running) break;
        this.onConnectivity(false);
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
    // Tasks can take minutes (large downloads, hashing): don't block commands.
    const job = m.task === "sync" ? this.scheduler.syncOne(m.eventId) : this.scheduler.verify(m.eventId);
    void job.catch((err) => console.error(`[receiver] relay task ${m.task} failed:`, (err as Error).message));
  }
}
