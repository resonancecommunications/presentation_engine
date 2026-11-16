import { createWriteStream } from "node:fs";
import { Readable, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  deviceEventSchema,
  eventManifestSchema,
  RELAY_POLL_SECONDS,
  type DeviceEvent,
  type EventManifest,
  type Heartbeat,
  type RelayMessage,
  type RelayResult,
  type SyncReport,
  type JoinableEvent,
  type JoinRequest,
  type JoinResult,
} from "@resonance/shared";

/** HTTP client for the central platform, authenticated as a registered device. */
export class PlatformClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  private url(p: string): string {
    return new URL(p, this.baseUrl.endsWith("/") ? this.baseUrl : this.baseUrl + "/").toString();
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, ...extra };
  }

  private async fail(res: Response, what: string): Promise<never> {
    let message = `${res.status} ${res.statusText}`;
    let code: string | null = null;
    try {
      const data = (await res.json()) as { error?: { message?: string; code?: string } };
      if (data.error?.message) message = data.error.message;
      code = data.error?.code ?? null;
    } catch {
      /* not json */
    }
    throw new PlatformError(res.status, `${what}: ${message}`, code);
  }

  async whoAmI(): Promise<{ device: { id: string; name: string }; serverTime: string }> {
    const res = await fetch(this.url("api/devices/me"), { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) await this.fail(res, "Device check failed");
    return (await res.json()) as { device: { id: string; name: string }; serverTime: string };
  }

  async getManifest(eventId: string): Promise<EventManifest> {
    const res = await fetch(this.url(`api/events/${encodeURIComponent(eventId)}/manifest`), {
      headers: this.headers(),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) await this.fail(res, "Could not fetch event manifest");
    return eventManifestSchema.parse(await res.json());
  }

  /**
   * Downloads to `dest`. When `resumeFrom` > 0, requests the remaining bytes
   * and appends; falls back to a full download if the server ignores the range.
   * Returns the number of bytes written in this call.
   */
  async download(
    downloadUrl: string,
    dest: string,
    resumeFrom: number,
    onBytes?: (n: number) => void,
  ): Promise<{ written: number; resumed: boolean }> {
    const headers = this.headers(resumeFrom > 0 ? { range: `bytes=${resumeFrom}-` } : {});
    const res = await fetch(this.url(downloadUrl.replace(/^\//, "")), { headers });
    if (res.status === 416 && resumeFrom > 0) {
      // Partial is already complete or larger than the file: start over.
      return this.download(downloadUrl, dest, 0, onBytes);
    }
    if (!res.ok || !res.body) await this.fail(res, "Download failed");
    const resumed = res.status === 206 && (res.headers.get("content-range") ?? "").startsWith(`bytes ${resumeFrom}-`);
    let written = 0;
    const counter = new TransformCounter((n) => {
      written += n;
      onBytes?.(n);
    });
    await pipeline(
      Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>),
      counter,
      createWriteStream(dest, { flags: resumed ? "a" : "w" }),
    );
    return { written, resumed };
  }

  /** One event's current platform status (also archived events, and events this device synced before). */
  async getMyEvent(eventId: string): Promise<DeviceEvent> {
    const res = await fetch(this.url(`api/devices/me/events/${encodeURIComponent(eventId)}`), { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) await this.fail(res, "Could not check the event on the platform");
    return deviceEventSchema.parse(((await res.json()) as { event: unknown }).event);
  }

  /** Events this device is assigned to. */
  async listMyEvents(): Promise<DeviceEvent[]> {
    const res = await fetch(this.url("api/devices/me/events"), { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) await this.fail(res, "Could not list assigned events");
    const data = (await res.json()) as { events: unknown[] };
    return data.events.map((e) => deviceEventSchema.parse(e));
  }

  /** The desktop app leaves an event (the computer stays registered). */
  async leaveEvent(eventId: string): Promise<void> {
    const res = await fetch(this.url("api/devices/me/leave"), {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ eventId }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) await this.fail(res, "Could not leave the event");
  }

  async heartbeat(hb: Heartbeat): Promise<void> {
    const res = await fetch(this.url("api/devices/heartbeat"), {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify(hb),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) await this.fail(res, "Heartbeat failed");
  }

  /** Long-poll for relayed commands/tasks; returns [] when the wait elapses. */
  async relayPoll(signal: AbortSignal, waitSeconds = RELAY_POLL_SECONDS): Promise<RelayMessage[]> {
    const res = await fetch(this.url(`api/devices/relay?wait=${waitSeconds}`), {
      headers: this.headers(),
      signal: AbortSignal.any([signal, AbortSignal.timeout((waitSeconds + 15) * 1000)]),
    });
    if (!res.ok) await this.fail(res, "Relay poll failed");
    return ((await res.json()) as { messages: RelayMessage[] }).messages;
  }

  async relayResult(result: RelayResult): Promise<void> {
    const res = await fetch(this.url("api/devices/relay/results"), {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify(result),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) await this.fail(res, "Relay result failed");
  }

  async reportSync(report: SyncReport): Promise<void> {
    const res = await fetch(this.url("api/devices/sync-report"), {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) await this.fail(res, "Sync report failed");
  }
}

export class PlatformError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

/**
 * The platform refused this computer's token: an administrator revoked it.
 * Only this exact answer counts — being offline or a server error never does.
 */
export const isRevoked = (err: unknown): boolean => err instanceof PlatformError && err.status === 401 && err.code === "invalid_device_token";


class TransformCounter extends Transform {
  constructor(private readonly onChunk: (n: number) => void) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    this.onChunk(chunk.length);
    cb(null, chunk);
  }
}

const base = (u: string, p: string) => new URL(p, u.endsWith("/") ? u : u + "/").toString();

async function errorOf(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: { message?: string } };
    return data.error?.message ?? fallback;
  } catch {
    return fallback;
  }
}

/** Events a platform has open for joining (no token needed). */
export async function listJoinableEvents(platformUrl: string): Promise<{ name: string; events: JoinableEvent[] }> {
  const res = await fetch(base(platformUrl, "api/join/events"), { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new PlatformError(res.status, await errorOf(res, `The platform answered ${res.status}`));
  const data = (await res.json()) as { name?: string; events?: JoinableEvent[] };
  if (!Array.isArray(data.events)) throw new PlatformError(502, "Not a Resonance platform");
  return { name: data.name ?? "Resonance platform", events: data.events };
}

/** Joins an event with its PIN; returns this computer's device (and a token when newly registered). */
export async function joinEvent(platformUrl: string, req: JoinRequest): Promise<JoinResult> {
  const res = await fetch(base(platformUrl, "api/join"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new PlatformError(res.status, await errorOf(res, `The platform answered ${res.status}`));
  return (await res.json()) as JoinResult;
}
