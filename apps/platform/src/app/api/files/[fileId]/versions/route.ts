import { z } from "zod";
import { json, route } from "@/server/http";
import { uploadInput } from "@/server/upload";
import { uploadNewVersion } from "@/server/services/files";

/** Upload a new version of an existing file. Body: raw bytes. Query: ?filename= */
export const POST = route<{ fileId: string }>("user", async ({ req, db, params, user }) => {
  const file = await uploadNewVersion(db, user, z.uuid().parse(params.fileId), uploadInput(req));
  return json({ file }, { status: 201 });
});
