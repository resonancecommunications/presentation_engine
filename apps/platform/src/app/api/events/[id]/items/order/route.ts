import { z } from "zod";
import { reorderSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { reorderItems } from "@/server/services/programItems";

export const PUT = route<{ id: string }>("user", async ({ req, db, params, user }) => {
  const { itemIds } = await body(req, reorderSchema);
  return { items: await reorderItems(db, user, z.uuid().parse(params.id), itemIds) };
});
