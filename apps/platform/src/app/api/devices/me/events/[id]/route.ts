import { route } from "@/server/http";
import { getDeviceEvent } from "@/server/services/devices";

/** One event's current status, for the receiver (e.g. before deleting its local copy). */
export const GET = route<{ id: string }>("device", async ({ db, device, params }) => ({ event: await getDeviceEvent(db, device.id, params.id) }));
