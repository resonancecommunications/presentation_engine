import { z } from "zod";
import { json, route } from "@/server/http";
import { uploadInput } from "@/server/upload";
import { getEvent } from "@/server/services/events";
import { listFiles, uploadNewFile } from "@/server/services/files";

type P = { id: string };

export const GET = route<P>("user", async ({ db, params }) => {
  const id = z.uuid().parse(params.id);
  await getEvent(db, id);
  return { files: await listFiles(db, id) };
});

/** Upload a new file. Body: raw file bytes. Query: ?filename=<original name> */
export const POST = route<P>("user", async ({ req, db, params, user }) => {
  const file = await uploadNewFile(db, user, z.uuid().parse(params.id), uploadInput(req));
  return json({ file }, { status: 201 });
});
