import os from "node:os";
import { Bonjour, type Service } from "bonjour-service";
import { PLATFORM_MDNS_TYPE, type JoinableEvent } from "@resonance/shared";
import { listJoinableEvents } from "../platformClient.ts";

export interface DiscoveredPlatform {
  url: string;
  name: string;
  /** Found on the local network (mDNS) rather than the built-in or typed address. */
  local: boolean;
  events: JoinableEvent[];
  /** Set when the platform was found but could not list its events. */
  error?: string;
}

const normalise = (u: string) => {
  const url = new URL(u);
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
};

/** Platforms announcing themselves on the local network (mDNS), for up to `timeoutMs`. */
export function browseLocalPlatforms(timeoutMs = 2500): Promise<{ url: string; name: string }[]> {
  return new Promise((resolve) => {
    let bonjour: Bonjour;
    try {
      bonjour = new Bonjour(undefined, () => {});
    } catch {
      return resolve([]);
    }
    const found = new Map<string, { url: string; name: string }>();
    const add = (s: Service) => {
      const addr = (s.addresses ?? []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? s.referer?.address;
      if (!addr) return;
      const path = typeof s.txt?.path === "string" ? s.txt.path : "/";
      const url = normalise(`http://${addr}:${s.port}${path}`);
      found.set(url, { url, name: s.name });
    };
    const browser = bonjour.find({ type: PLATFORM_MDNS_TYPE }, add);
    setTimeout(() => {
      browser.stop();
      bonjour.destroy();
      resolve([...found.values()]);
    }, timeoutMs);
  });
}

/**
 * Everything the desktop app can join: platforms on the local network, the
 * built-in online platform, the one this computer is connected to and a typed
 * address. Each is asked for its events open for joining.
 */
export async function discoverJoinable(opts: { builtIn?: string; current?: string | null; typed?: string | null; browse?: () => Promise<{ url: string; name: string }[]> }): Promise<DiscoveredPlatform[]> {
  const local = await (opts.browse ?? browseLocalPlatforms)().catch(() => []);
  const candidates = new Map<string, { name: string; local: boolean }>();
  for (const p of local) candidates.set(p.url, { name: p.name, local: true });
  for (const u of [opts.typed, opts.current, opts.builtIn]) {
    if (!u) continue;
    try {
      const url = normalise(u);
      if (!candidates.has(url)) candidates.set(url, { name: "", local: false });
    } catch {
      /* not a URL */
    }
  }
  return Promise.all(
    [...candidates].map(async ([url, c]) => {
      try {
        const r = await listJoinableEvents(url);
        return { url, name: c.name || r.name, local: c.local, events: r.events };
      } catch (err) {
        return { url, name: c.name || new URL(url).host, local: c.local, events: [], error: (err as Error).message };
      }
    }),
  );
}

/** A friendly default name for this computer ("Stage-MacBook.local" -> "Stage-MacBook"). */
export const computerName = () => os.hostname().replace(/\.(local|lan|home)$/i, "").slice(0, 120) || "Presentation computer";
