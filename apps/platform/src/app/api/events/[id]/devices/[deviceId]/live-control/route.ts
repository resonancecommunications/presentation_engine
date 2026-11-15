import { z } from "zod";
import { body, route } from "@/server/http";
import { getRelay } from "@/server/relay";
import { AppError, forbidden } from "@/server/errors";
import { logActivity } from "@/server/services/activity";
import { listEventDevices } from "@/server/services/devices";
import { getEvent } from "@/server/services/events";

const requestSchema = z.object({
  /**
   * "open": pair this browser and return live-control links that open signed in.
   * "share": the links a tablet or phone scans (QR code), which pair with the PIN.
   */
  mode: z.enum(["open", "share"]),
  /** A random id this browser keeps, so opening again replaces its earlier pairing. */
  browserId: z.string().min(16).max(80).optional(),
});

/** Only plain web addresses on the venue network are passed on to the browser. */
const webUrl = (u: string) => {
  try {
    const url = new URL(u);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin + url.pathname : null;
  } catch {
    return null;
  }
};

/**
 * Live control of a presentation computer from the workspace. The platform
 * checks the person's access to the event, then asks the computer (through the
 * relay) for its pairing PIN and addresses and, to open live control here,
 * pairs this browser. The control page itself is served by the computer on the
 * venue network, so the browser must be on that network.
 */
export const POST = route<{ id: string; deviceId: string }>("user", async ({ req, db, params, user }) => {
  const eventId = z.uuid().parse(params.id);
  const deviceId = z.uuid().parse(params.deviceId);
  await getEvent(db, eventId);
  const device = (await listEventDevices(db, eventId)).find((d) => d.id === deviceId && !d.revokedAt);
  if (!device) throw forbidden("This presentation computer is not assigned to the event");
  const input = await body(req, requestSchema);
  if (input.mode === "open" && !input.browserId) throw new AppError(400, "invalid_request", "browserId is required to open live control");

  const result = await getRelay().sendPairLink(deviceId, input.mode === "open" ? { name: `${user.name} · browser`, id: input.browserId! } : undefined);
  if (!result.ok || !result.pairLink) throw new AppError(502, "receiver_error", result.error ?? "The presentation computer did not answer");
  const { pin, controlUrls, token } = result.pairLink;
  const urls = controlUrls.map(webUrl).filter((u): u is string => !!u);
  if (!urls.length) throw new AppError(409, "no_address", "The presentation computer has no address on the network yet");

  if (input.mode === "open") {
    if (!token) throw new AppError(502, "receiver_error", "The presentation computer did not pair this browser");
    await logActivity(db, eventId, user.id, "presentation.browser_paired", { device: device.name });
    // The token travels in the fragment: it never reaches a server log.
    return { links: urls.map((u) => ({ host: new URL(u).host, url: `${u}#paired=${encodeURIComponent(token)}` })) };
  }
  return { pin, links: urls.map((u) => ({ host: new URL(u).host, url: `${u}#pin=${pin}` })) };
});
