import { joinRequestSchema } from "@resonance/shared";
import { body, clientIp, route } from "@/server/http";
import { tooManyRequests } from "@/server/errors";
import { hitRateLimit, resetRateLimit } from "@/server/auth/rateLimit";
import { joinEvent } from "@/server/services/join";

/**
 * Desktop app: join an event with its PIN. Creates (or reuses) this computer's
 * device and returns its token once. Limited per address; the event itself
 * closes joining after too many wrong PINs.
 */
export const POST = route("public", async ({ req, db }) => {
  const input = await body(req, joinRequestSchema);
  const ip = clientIp(req);
  const key = `join:${ip}:${input.eventId}`;
  if (hitRateLimit(key, 5, 60_000)) throw tooManyRequests("Too many tries. Wait a minute, then try again.");
  const result = await joinEvent(db, input, ip === "local" ? null : ip);
  resetRateLimit(key);
  return result;
});
