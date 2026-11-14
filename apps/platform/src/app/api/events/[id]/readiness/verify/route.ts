import { z } from "zod";
import { route } from "@/server/http";
import { getRelay } from "@/server/relay";
import { logActivity } from "@/server/services/activity";
import { listEventDevices } from "@/server/services/devices";
import { getEvent } from "@/server/services/events";

/**
 * Asks every assigned presentation computer to sync the event and then fully
 * re-verify its local files (SHA-256). Results arrive as sync reports; the
 * readiness check reflects them. Computers not currently connected pick the
 * request up when they reconnect.
 */
export const POST = route<{ id: string }>("user", async ({ db, params, user }) => {
  const id = z.uuid().parse(params.id);
  await getEvent(db, id);
  const relay = getRelay();
  const devices = (await listEventDevices(db, id)).filter((d) => !d.revokedAt);
  for (const d of devices) {
    relay.sendTask(d.id, "sync", id);
    relay.sendTask(d.id, "verify", id);
  }
  await logActivity(db, id, user.id, "readiness.verify_requested", { deviceCount: devices.length });
  return { requested: devices.map((d) => ({ id: d.id, name: d.name, connected: d.relayConnected })) };
});
