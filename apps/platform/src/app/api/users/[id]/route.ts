import { z } from "zod";
import { body, route } from "@/server/http";
import { invalidState, notFound } from "@/server/errors";
import { deleteUserSessions } from "@/server/auth/session";
import { setUserActive } from "@/server/services/users";

const patchSchema = z.object({ isActive: z.boolean() });

export const PATCH = route<{ id: string }>("admin", async ({ req, db, params, user }) => {
  const id = z.uuid().parse(params.id);
  const input = await body(req, patchSchema);
  if (id === user.id && !input.isActive) throw invalidState("You cannot deactivate your own account");
  const updated = await setUserActive(db, id, input.isActive);
  if (!updated) throw notFound("User");
  if (!input.isActive) await deleteUserSessions(db, id);
  return { user: updated };
});
