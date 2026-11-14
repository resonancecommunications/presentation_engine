import { z } from "zod";
import { fileRenameSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteFile, getFile, renameFile } from "@/server/services/files";

type P = { fileId: string };
const id = (p: P) => z.uuid().parse(p.fileId);

export const GET = route<P>("user", async ({ db, params }) => ({ file: await getFile(db, id(params)) }));

export const PATCH = route<P>("user", async ({ req, db, params, user }) => {
  const { displayName } = await body(req, fileRenameSchema);
  return { file: await renameFile(db, user, id(params), displayName) };
});

export const DELETE = route<P>("user", async ({ db, params, user }) => {
  await deleteFile(db, user, id(params));
});
