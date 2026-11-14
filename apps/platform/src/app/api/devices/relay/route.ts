import { RELAY_POLL_SECONDS } from "@resonance/shared";
import { route } from "@/server/http";
import { getRelay } from "@/server/relay";

/** Receiver long-poll for relayed commands and tasks. `?wait=<seconds>` (max 25). */
export const GET = route("device", async ({ req, device }) => {
  const wait = Math.min(RELAY_POLL_SECONDS, Math.max(0, Number(new URL(req.url).searchParams.get("wait") ?? RELAY_POLL_SECONDS) || 0));
  const messages = await getRelay().poll(device.id, wait * 1000, req.signal);
  return { messages };
});
