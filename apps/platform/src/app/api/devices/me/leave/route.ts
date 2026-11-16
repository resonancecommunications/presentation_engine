import { z } from "zod";
import { body, route } from "@/server/http";
import { removeDeviceFromEvent } from "@/server/services/devices";

/** The desktop app leaves an event (the computer stays registered and can join another). */
export const POST = route("device", async ({ req, db, device }) => {
  const { eventId } = await body(req, z.object({ eventId: z.uuid() }));
  await removeDeviceFromEvent(db, null, eventId, device.id);
  return { left: true };
});
