import os from "node:os";
import { Bonjour } from "bonjour-service";
import { PLATFORM_MDNS_TYPE } from "@resonance/shared";

/**
 * Announces this platform on the local network (mDNS / Bonjour) so desktop
 * apps on the same network find it without typing an address. Multicast does
 * not leave the local network, so this is harmless on a cloud server.
 * Turn off with RESONANCE_ADVERTISE=0.
 */
export function advertisePlatform(): void {
  if (process.env.RESONANCE_ADVERTISE === "0") return;
  const holder = globalThis as { __resonanceAdvertised?: boolean };
  if (holder.__resonanceAdvertised) return; // once per process (dev reloads modules)
  holder.__resonanceAdvertised = true;
  const port = Number(process.env.PORT ?? 3000);
  const name = process.env.RESONANCE_PLATFORM_NAME ?? `Resonance platform (${os.hostname().replace(/\.local$/, "")})`;
  try {
    const bonjour = new Bonjour(undefined, (err: Error) => console.warn("[platform] network announcement failed:", err.message));
    bonjour.publish({ name, type: PLATFORM_MDNS_TYPE, port, txt: { path: "/", v: "1" } });
    const stop = () => bonjour.unpublishAll(() => bonjour.destroy());
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    console.log(`[platform] announced on the local network as "${name}" (port ${port})`);
  } catch (err) {
    console.warn("[platform] network announcement unavailable:", (err as Error).message);
  }
}
