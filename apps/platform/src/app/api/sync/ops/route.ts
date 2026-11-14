import { syncRequestSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { applySyncOps } from "@/server/services/sync";

/**
 * Applies a batch of coordinator operations recorded (possibly offline) on a
 * tablet. Idempotent per opId; results per op: applied / duplicate /
 * superseded / merged / rejected.
 */
export const POST = route("user", async ({ req, db, user }) => {
  const { ops, timeZone } = await body(req, syncRequestSchema);
  return { results: await applySyncOps(db, user, ops, timeZone), serverTime: new Date().toISOString() };
});
