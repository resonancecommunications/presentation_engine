import { z } from "zod";
import { userUpdateSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteUser, updateUser } from "@/server/services/users";

type P = { id: string };

/** Administrators: edit a user's name, email, role, or (de)activate them. */
export const PATCH = route<P>("admin", async ({ req, db, params, user }) => ({
  user: await updateUser(db, user.id, z.uuid().parse(params.id), await body(req, userUpdateSchema)),
}));

/** Administrators: delete a user (not yourself, not the last active administrator). */
export const DELETE = route<P>("admin", async ({ db, params, user }) => {
  await deleteUser(db, user.id, z.uuid().parse(params.id));
  return { ok: true };
});
