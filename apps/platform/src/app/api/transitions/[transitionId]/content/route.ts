import { z } from "zod";
import { route } from "@/server/http";
import { forbidden } from "@/server/errors";
import { serveStored } from "@/server/storage/serve";
import { listDeviceEvents } from "@/server/services/devices";
import { effectiveTransition, getTransitionById } from "@/server/services/transitions";

/**
 * Streams a transition video: to staff (preview), and to a presentation
 * computer only when it is the video one of its events plays.
 */
export const GET = route<{ transitionId: string }>("user_or_device", async ({ req, db, params, device }) => {
  const t = await getTransitionById(db, z.uuid().parse(params.transitionId));
  if (device) {
    const mine = await listDeviceEvents(db, device.id);
    const used = await Promise.all(mine.map((e) => effectiveTransition(db, e.id).then((x) => x?.id === t.id)));
    if (!used.some(Boolean)) throw forbidden("This transition is not used by an event assigned to this device");
  }
  return serveStored(req, t);
});
