import { z } from "zod";
import { passwordSetSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { setUserPassword } from "@/server/services/users";

/** Administrators set a user's password; the user is signed out everywhere. */
export const PUT = route<{ id: string }>("admin", async ({ req, db, params, user }) => {
  const { password } = await body(req, passwordSetSchema);
  await setUserPassword(db, user.id, z.uuid().parse(params.id), password);
  return { ok: true };
});
