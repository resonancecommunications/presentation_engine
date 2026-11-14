import { z } from "zod";
import { eventStatusSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { changeEventStatus } from "@/server/services/events";

export const POST = route<{ id: string }>("user", async ({ req, db, params, user }) => {
  const { status } = await body(req, eventStatusSchema);
  return { event: await changeEventStatus(db, user, z.uuid().parse(params.id), status) };
});
