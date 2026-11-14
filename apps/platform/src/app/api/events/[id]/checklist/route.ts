import { z } from "zod";
import { checklistCreateSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { getEvent } from "@/server/services/events";
import { addChecklistItem, listChecklist } from "@/server/services/checklist";

type P = { id: string };

export const GET = route<P>("user", async ({ db, params }) => {
  const id = z.uuid().parse(params.id);
  await getEvent(db, id);
  return { checklist: await listChecklist(db, id) };
});

export const POST = route<P>("user", async ({ req, db, params, user }) => {
  const id = z.uuid().parse(params.id);
  const { title, section } = await body(req, checklistCreateSchema);
  await addChecklistItem(db, user, id, title, section);
  return json({ checklist: await listChecklist(db, id) }, { status: 201 });
});
