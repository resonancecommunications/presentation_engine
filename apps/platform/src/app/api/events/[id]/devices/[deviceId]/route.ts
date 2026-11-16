import { z } from "zod";
import { route } from "@/server/http";
import { removeDeviceFromEvent } from "@/server/services/devices";

/** Takes one presentation computer off the event (it deletes the event's files and goes back to "Join an event"). */
export const DELETE = route<{ id: string; deviceId: string }>("user", async ({ db, params, user }) => ({
  devices: await removeDeviceFromEvent(db, user, z.uuid().parse(params.id), z.uuid().parse(params.deviceId)),
}));
