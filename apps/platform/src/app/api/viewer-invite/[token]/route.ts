import { clientIp, route } from "@/server/http";
import { tooManyRequests } from "@/server/errors";
import { hitRateLimit } from "@/server/auth/rateLimit";
import { eventForInvite } from "@/server/services/members";

/**
 * Public: what a viewer invite (QR code) opens — the event's title, date and
 * venue — and who is signed in on this browser, if anyone.
 */
export const GET = route<{ token: string }>("public", async ({ req, db, params, user }) => {
  if (hitRateLimit(`viewer-invite:${clientIp(req)}`, 60, 60_000)) throw tooManyRequests("Too many requests. Wait a minute.");
  return { event: await eventForInvite(db, params.token), me: user ? { name: user.name, role: user.role } : null };
});
