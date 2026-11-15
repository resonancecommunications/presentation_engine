import { clientIp, route } from "@/server/http";
import { tooManyRequests } from "@/server/errors";
import { hitRateLimit } from "@/server/auth/rateLimit";
import { listJoinableEvents } from "@/server/services/join";

/** Desktop app: events an administrator opened for joining (title, date, venue only). */
export const GET = route("public", async ({ req, db }) => {
  if (hitRateLimit(`join-list:${clientIp(req)}`, 60, 60_000)) throw tooManyRequests("Too many requests. Try again in a minute.");
  return { name: process.env.RESONANCE_PLATFORM_NAME ?? "Resonance platform", events: await listJoinableEvents(db) };
});
