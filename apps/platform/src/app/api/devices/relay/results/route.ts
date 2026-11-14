import { relayResultSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { getRelay } from "@/server/relay";

export const POST = route("device", async ({ req, device }) => {
  const result = await body(req, relayResultSchema);
  return { accepted: getRelay().resolve(device.id, result) };
});
