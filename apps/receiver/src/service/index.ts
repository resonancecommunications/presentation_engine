import path from "node:path";
import { fileURLToPath } from "node:url";
import { initialTimer, RECEIVER_DEFAULT_PORT, type ReceiverState, type ScreenInfo } from "@resonance/shared";
import { LocalStore } from "../localStore.ts";
import { PlatformClient } from "../platformClient.ts";
import { RECEIVER_VERSION } from "../version.ts";
import { Hub } from "./hub.ts";
import { ScreenSettings } from "./screens.ts";
import { lanAddresses } from "./net.ts";
import { PairingStore } from "./pairing.ts";
import { RelayClient } from "./relay.ts";
import { Scheduler } from "./scheduler.ts";
import { createReceiverServer } from "./server.ts";

export interface ReceiverOptions {
  dataDir: string;
  /** Omit to run offline-only (no sync / heartbeat). */
  platform?: { url: string; token: string; deviceName?: string | null };
  host?: string;
  port?: number;
  /** Directory with the built web apps. Built from source when `buildWeb` is true. */
  webDir?: string;
  buildWeb?: boolean;
  syncIntervalMs?: number;
  heartbeatMs?: number;
  commandTimeoutMs?: number;
  /** Long-poll the platform for relayed commands (default true when a platform is configured). */
  relay?: boolean;
}

export interface ReceiverHandle {
  port: number;
  localUrl: string;
  controlUrls: () => string[];
  state: ReceiverState;
  pairing: PairingStore;
  hub: Hub;
  scheduler: Scheduler;
  setScreens(screens: ScreenInfo[] | null): void;
  close(): Promise<void>;
}

/** RESONANCE_SYNC_MINUTES (1–120) sets the periodic sync; default 5 minutes. */
function syncIntervalFromEnv(): number {
  const m = Number(process.env.RESONANCE_SYNC_MINUTES);
  return Number.isFinite(m) && m >= 1 && m <= 120 ? m * 60_000 : 5 * 60_000;
}

export const defaultWebDir = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/web");

export async function startReceiver(opts: ReceiverOptions): Promise<ReceiverHandle> {
  const webDir = opts.webDir ?? defaultWebDir();
  if (opts.buildWeb ?? true) {
    const { buildWeb } = await import("./webBuild.ts");
    await buildWeb(webDir);
  }
  const store = new LocalStore(opts.dataDir);
  const pairing = await PairingStore.open(opts.dataDir);
  const state: ReceiverState = {
    receiver: {
      version: RECEIVER_VERSION,
      deviceName: opts.platform?.deviceName ?? null,
      platformConfigured: !!opts.platform,
      platformOnline: false,
      lastSyncAt: null,
      syncing: false,
      syncError: null,
    },
    display: { connected: false, screens: null, needsInteraction: false },
    current: null,
    holding: { active: false, message: null },
    screens: [],
    timer: initialTimer(),
    events: [],
    controllers: 0,
  };
  const hub = new Hub(state, store, pairing, opts.commandTimeoutMs, await ScreenSettings.open(opts.dataDir));
  const host = opts.host ?? "0.0.0.0";
  let port = opts.port ?? RECEIVER_DEFAULT_PORT;
  const controlUrls = () =>
    host === "0.0.0.0" ? lanAddresses().map((a) => `http://${a}:${port}/control`) : [`http://${host}:${port}/control`];
  // Created below; the server only calls it on request.
  let scheduler!: Scheduler;
  const server = createReceiverServer({
    hub,
    store,
    pairing,
    webDir,
    controlUrls,
    verify: (eventId) => scheduler.verify(eventId),
    syncNow: () => scheduler.syncAll(),
    purge: (eventId) => scheduler.purgeEvent(eventId),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (typeof address === "object" && address) port = address.port;

  const client = opts.platform ? new PlatformClient(opts.platform.url, opts.platform.token) : null;
  scheduler = new Scheduler(state, store, client, () => hub.changed(), {
    syncIntervalMs: opts.syncIntervalMs ?? syncIntervalFromEnv(),
    heartbeatMs: opts.heartbeatMs ?? 30_000,
    controlUrls,
    paired: () => pairing.list(),
  });
  await scheduler.start();
  hub.onStateChange = () => scheduler.nudgeHeartbeat();
  const relay = client
    ? new RelayClient(client, hub, scheduler, pairing, (online, recovered) => {
        if (state.receiver.platformOnline !== online) {
          state.receiver.platformOnline = online;
          hub.changed();
        }
        // Back online after an outage: catch up now instead of at the next periodic sync.
        if (recovered) void scheduler.syncAll();
      })
    : null;
  if (opts.relay ?? true) relay?.start();

  return {
    port,
    localUrl: `http://127.0.0.1:${port}`,
    controlUrls,
    state,
    pairing,
    hub,
    scheduler,
    setScreens(screens) {
      state.display.screens = screens;
      // Presentation screens, in order: each gets its own display window.
      hub.setKnownScreens(screens ? screens.filter((s) => s.presentation).map(({ id, label, width, height }) => ({ id, label, width, height })) : null);
    },
    async close() {
      await relay?.stop();
      scheduler.stop();
      hub.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
