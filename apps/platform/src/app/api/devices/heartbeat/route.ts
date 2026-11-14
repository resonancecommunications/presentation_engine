import { heartbeatSchema } from "@resonance/shared";
import { body, clientIp, route } from "@/server/http";
import { recordHeartbeat } from "@/server/services/devices";

/** Periodic receiver check-in: control URLs on the LAN, version and status snapshot. */
export const POST = route("device", async ({ req, db, device }) => {
  await recordHeartbeat(db, device, await body(req, heartbeatSchema), clientIp(req));
  return { ok: true, serverTime: new Date().toISOString() };
});
