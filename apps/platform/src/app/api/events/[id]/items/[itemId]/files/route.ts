import { z } from "zod";
import { itemFilesSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { setItemFiles } from "@/server/services/files";

/** Replace the ordered list of files assigned to a program item. */
export const PUT = route<{ id: string; itemId: string }>("user", async ({ req, db, params, user }) => {
  const { fileIds } = await body(req, itemFilesSchema);
  return setItemFiles(db, user, z.uuid().parse(params.id), z.uuid().parse(params.itemId), fileIds);
});
