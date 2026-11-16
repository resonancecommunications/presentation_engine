import { z } from "zod";
import { route } from "@/server/http";
import { deleteUpdate } from "@/server/services/updates";

export const DELETE = route<{ id: string; updateId: string }>("member", async ({ db, params, user }) => {
  await deleteUpdate(db, user, z.uuid().parse(params.id), z.uuid().parse(params.updateId));
});
