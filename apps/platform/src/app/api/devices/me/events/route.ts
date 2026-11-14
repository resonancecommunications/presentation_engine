import { route } from "@/server/http";
import { listDeviceEvents } from "@/server/services/devices";

/** Events this receiver should keep synchronised. */
export const GET = route("device", async ({ db, device }) => ({ events: await listDeviceEvents(db, device.id) }));
