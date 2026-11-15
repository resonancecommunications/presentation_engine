import { z } from "zod";
import { route } from "@/server/http";
import { unpairController } from "@/server/services/devices";

/** Administrator unpairs a tablet from a presentation computer (relayed to the receiver). */
export const DELETE = route<{ id: string; controllerId: string }>("admin", async ({ db, params }) => {
  await unpairController(db, z.uuid().parse(params.id), z.uuid().parse(params.controllerId));
  return { unpaired: true };
});
