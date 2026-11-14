import { z } from "zod";
import { itemStatusSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { setItemStatus } from "@/server/services/programItems";

export const POST = route<{ id: string; itemId: string }>("user", async ({ req, db, params, user }) =>
  setItemStatus(db, user, z.uuid().parse(params.id), z.uuid().parse(params.itemId), await body(req, itemStatusSchema)),
);
