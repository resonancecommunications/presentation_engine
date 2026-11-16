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
import { computerName, discoverJoinable } from "./discovery.ts";
import { joinEvent } from "../platformClient.ts";
import { forgetPlatform, readConfigFile, saveConfig, type ReceiverConfig } from "../config.ts";
import { DEFAULT_PLATFORM_URL } from "../defaults.ts";

export interface ReceiverOptions {
  dataDir: string;
  /** Omit to run offline-only (no sync / heartbeat). */
  platform?: { url: string; token: string; deviceName?: string | null; joinedEvent?: { id: string; title: string } | null };
  /**
   * Where joining an event from the desktop app saves the platform address and
   * device token (the receiver config file). Omit to keep joins in memory only.
   */
  configFile?: string;
  /** Built-in online platform address offered when joining (default: DEFAULT_PLATFORM_URL). */
  defaultPlatformUrl?: string;
  /** Local-network discovery (tests replace it). */
  browsePlatforms?: () => Promise<{ url: string; name: string }[]>;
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
  /** Connects to a platform at runtime (after joining an event); no restart needed. */
  connectPlatform(p: { url: string; token: string; deviceName: string | null; joinedEvent: { id: string; title: string } | null }): Promise<void>;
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
      platformUrl: opts.platform?.url ?? null,
      joinedEvent: opts.platform?.joinedEvent ?? null,
      removed: null,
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
    join: {
      discover: (typed) => discoverJoinable({ builtIn: opts.defaultPlatformUrl ?? DEFAULT_PLATFORM_URL, current: state.receiver.platformUrl, typed, browse: opts.browsePlatforms }),
      join: (req) => joinFromApp(req),
      computerName,
      leave: () => leaveFromApp(),
    },
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (typeof address === "object" && address) port = address.port;

  const client = opts.platform ? new PlatformClient(opts.platform.url, opts.platform.token) : null;
  /** The platform connection in use (to reuse this computer's device when rejoining). */
  let current: { url: string; token: string } | null = opts.platform ? { url: opts.platform.url, token: opts.platform.token } : null;
  /** The client whose refusal means "revoked" (a replaced connection is ignored). */
  let activeClient: PlatformClient | null = client;
  let relay: RelayClient | null = null;
  scheduler = new Scheduler(state, store, client, () => hub.changed(), {
    syncIntervalMs: opts.syncIntervalMs ?? syncIntervalFromEnv(),
    heartbeatMs: opts.heartbeatMs ?? 30_000,
    controlUrls,
    paired: () => pairing.list(),
    onRevoked: (c) => void handleRevoked(c),
    closeEvent: (eventId) => hub.closeEvent(eventId),
    onJoinedEventGone: () => void saveJoinedEvent(null),
  });
  await scheduler.start();
  hub.onStateChange = () => scheduler.nudgeHeartbeat();
  const makeRelay = (c: PlatformClient | null) =>
    c
      ? new RelayClient(
          c,
          hub,
          scheduler,
          pairing,
          (online, recovered) => {
            if (state.receiver.platformOnline !== online) {
              state.receiver.platformOnline = online;
              hub.changed();
            }
            // Back online after an outage: catch up now instead of at the next periodic sync.
            if (recovered) void scheduler.syncAll();
          },
          () => void handleRevoked(c),
          controlUrls,
        )
      : null;
  relay = makeRelay(client);
  const relayEnabled = opts.relay ?? true;
  if (relayEnabled) relay?.start();

  async function connectPlatform(p: { url: string; token: string; deviceName: string | null; joinedEvent: { id: string; title: string } | null }) {
    await relay?.stop();
    const c = new PlatformClient(p.url, p.token);
    current = { url: p.url, token: p.token };
    activeClient = c;
    Object.assign(state.receiver, { platformConfigured: true, platformUrl: p.url, deviceName: p.deviceName, joinedEvent: p.joinedEvent, removed: null, assignedEvents: null, platformOnline: false, syncError: null });
    hub.changed();
    relay = makeRelay(c);
    if (relayEnabled) relay?.start();
    await scheduler.setClient(c);
  }

  /** Desktop app: join an event with its PIN, save the link, connect. */
  async function joinFromApp(req: { platformUrl: string; eventId: string; pin: string; computerName: string }) {
    const saved = opts.configFile ? await readConfigFile(opts.configFile).catch(() => ({}) as Partial<ReceiverConfig>) : {};
    const sameUrl = (a?: string | null, b?: string) => !!a && !!b && a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
    // Rejoining the same platform keeps this computer's device (and its history).
    const knownToken = sameUrl(saved.platformUrl, req.platformUrl) ? saved.deviceToken : sameUrl(current?.url, req.platformUrl) ? current?.token : undefined;
    const result = await joinEvent(req.platformUrl, { eventId: req.eventId, pin: req.pin, computerName: req.computerName, ...(knownToken ? { deviceToken: knownToken } : {}) });
    const token = result.token ?? knownToken;
    if (!token) throw new Error("The platform did not return a device token");
    const joinedEvent = { id: result.event.id, title: result.event.title };
    if (opts.configFile) {
      await saveConfig({ platformUrl: req.platformUrl, deviceToken: token, dataDir: opts.dataDir, joinedEvent }, opts.configFile);
    }
    await connectPlatform({ url: req.platformUrl, token, deviceName: result.device.name, joinedEvent });
    return result;
  }

  /** Keeps the saved joined event in step (the token stays). */
  async function saveJoinedEvent(joinedEvent: { id: string; title: string } | null) {
    if (!opts.configFile || !current) return;
    await saveConfig({ platformUrl: current.url, deviceToken: current.token, dataDir: opts.dataDir, joinedEvent }, opts.configFile).catch((err) =>
      console.error("[receiver] could not save the receiver config:", (err as Error).message),
    );
  }

  /**
   * Desktop app: leave the joined event. The platform takes the computer off
   * the event; the sync that follows closes its files on screen and deletes
   * them, and the operator console shows "Join an event". The computer stays
   * registered, so joining another event keeps its device.
   */
  async function leaveFromApp() {
    const joined = state.receiver.joinedEvent;
    // Joined from the app, or assigned by staff on the platform.
    const targets = joined ? [joined] : scheduler.assigned;
    if (!activeClient || !targets.length) throw Object.assign(new Error("This computer is not in an event"), { status: 409 });
    for (const e of targets) await activeClient.leaveEvent(e.id);
    state.receiver.joinedEvent = null;
    hub.changed();
    await saveJoinedEvent(null);
    await scheduler.syncAll();
  }

  /**
   * An administrator revoked this computer (the platform refused its token).
   * It disconnects, closes what is on screen, deletes every event's files,
   * unpairs its tablets and forgets the platform; the operator console goes
   * back to "Join an event". Ignored for a connection already replaced.
   */
  async function handleRevoked(c: PlatformClient) {
    if (c !== activeClient) return;
    activeClient = null;
    const platformUrl = current?.url ?? null;
    current = null;
    console.warn("[receiver] this computer was revoked by an administrator: removing its event files");
    Object.assign(state.receiver, {
      platformConfigured: false,
      platformUrl: null,
      deviceName: null,
      joinedEvent: null,
      assignedEvents: null,
      platformOnline: false,
      syncError: null,
      removed: { at: new Date().toISOString(), platformUrl },
    });
    hub.changed();
    const r = relay;
    relay = null;
    await r?.stop();
    await scheduler.setClient(null);
    await hub.clearScreens().catch(() => {});
    for (const id of await pairing.revokeTablets()) hub.disconnectController(id);
    if (opts.configFile) await forgetPlatform(opts.dataDir, opts.configFile).catch((err) => console.error("[receiver] could not clear the saved platform:", (err as Error).message));
    await scheduler.removeAllEvents();
    hub.changed();
  }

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
    connectPlatform,
    async close() {
      await relay?.stop();
      scheduler.stop();
      hub.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
