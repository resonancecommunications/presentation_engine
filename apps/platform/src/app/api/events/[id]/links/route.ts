import { z } from "zod";
import { linkCreateSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { createLink } from "@/server/services/files";

/** Add a live website link to the event (shown in the presentation window; needs internet at the venue). */
export const POST = route<{ id: string }>("user", async ({ req, db, params, user }) => {
  const { title, url } = await body(req, linkCreateSchema);
  const file = await createLink(db, user, z.uuid().parse(params.id), title, url);
  return json({ file }, { status: 201 });
});
