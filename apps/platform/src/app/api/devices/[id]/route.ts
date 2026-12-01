import { z } from "zod";
import { body, route } from "@/server/http";
import { deleteDevice, revokeDevice } from "@/server/services/devices";

export const PATCH = route<{ id: string }>("admin", async ({ req, db, params, user }) => {
  await body(req, z.object({ revoked: z.literal(true) }));
  return { device: await revokeDevice(db, z.uuid().parse(params.id), user.id) };
});

/** Administrators delete a presentation computer (revoked first if needed; the app then clears its files). */
export const DELETE = route<{ id: string }>("admin", async ({ db, params, user }) => {
  await deleteDevice(db, z.uuid().parse(params.id), user.id);
  return { ok: true };
});
