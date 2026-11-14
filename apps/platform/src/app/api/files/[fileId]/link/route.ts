import { z } from "zod";
import { linkCreateSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { updateLink } from "@/server/services/files";

/** Change a link's URL (creates a new version). */
export const POST = route<{ fileId: string }>("user", async ({ req, db, params, user }) => {
  const { url } = await body(req, linkCreateSchema.pick({ url: true }));
  const file = await updateLink(db, user, z.uuid().parse(params.fileId), url);
  return json({ file }, { status: 201 });
});
