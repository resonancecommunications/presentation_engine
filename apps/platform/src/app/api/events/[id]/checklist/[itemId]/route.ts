import { z } from "zod";
import { checklistUpdateSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteChecklistItem, listChecklist, updateChecklistItem } from "@/server/services/checklist";

type P = { id: string; itemId: string };
const ids = (p: P) => [z.uuid().parse(p.id), z.uuid().parse(p.itemId)] as const;

export const PATCH = route<P>("user", async ({ req, db, params, user }) => {
  const [eventId, itemId] = ids(params);
  await updateChecklistItem(db, user, eventId, itemId, await body(req, checklistUpdateSchema));
  return { checklist: await listChecklist(db, eventId) };
});

export const DELETE = route<P>("user", async ({ db, params, user }) => {
  const [eventId, itemId] = ids(params);
  await deleteChecklistItem(db, user, eventId, itemId);
  return { checklist: await listChecklist(db, eventId) };
});
