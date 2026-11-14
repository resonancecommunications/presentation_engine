import { userCreateSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { createUser, listUsers } from "@/server/services/users";

/** Any signed-in user may list users (needed to assign coordinators). */
export const GET = route("user", async ({ db }) => ({ users: await listUsers(db) }));

export const POST = route("admin", async ({ req, db }) => {
  const user = await createUser(db, await body(req, userCreateSchema));
  return json({ user }, { status: 201 });
});
