import { z } from "zod";
import { programItemUpdateSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteItem, updateItem } from "@/server/services/programItems";

type P = { id: string; itemId: string };
const ids = (p: P) => [z.uuid().parse(p.id), z.uuid().parse(p.itemId)] as const;

export const PATCH = route<P>("user", async ({ req, db, params, user }) => {
  const [eventId, itemId] = ids(params);
  return { item: await updateItem(db, user, eventId, itemId, await body(req, programItemUpdateSchema)) };
});

export const DELETE = route<P>("user", async ({ db, params, user }) => {
  const [eventId, itemId] = ids(params);
  await deleteItem(db, user, eventId, itemId);
});
