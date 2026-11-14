import { z } from "zod";
import { programItemCreateSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { getEvent } from "@/server/services/events";
import { createItem, listItems } from "@/server/services/programItems";

type P = { id: string };

export const GET = route<P>("user", async ({ db, params }) => {
  const id = z.uuid().parse(params.id);
  await getEvent(db, id);
  return { items: await listItems(db, id) };
});

export const POST = route<P>("user", async ({ req, db, params, user }) => {
  const item = await createItem(db, user, z.uuid().parse(params.id), await body(req, programItemCreateSchema));
  return json({ item }, { status: 201 });
});
