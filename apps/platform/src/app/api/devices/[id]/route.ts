import { z } from "zod";
import { body, route } from "@/server/http";
import { revokeDevice } from "@/server/services/devices";

export const PATCH = route<{ id: string }>("admin", async ({ req, db, params, user }) => {
  await body(req, z.object({ revoked: z.literal(true) }));
  return { device: await revokeDevice(db, z.uuid().parse(params.id), user.id) };
});
