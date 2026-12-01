import { z } from "zod";
import { checklistTemplateSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteChecklistTemplate, getChecklistTemplate, updateChecklistTemplate } from "@/server/services/checklistTemplates";

type P = { id: string };

export const GET = route<P>("user", async ({ db, params }) => ({ template: await getChecklistTemplate(db, z.uuid().parse(params.id)) }));

export const PUT = route<P>("user", async ({ req, db, params }) => ({
  template: await updateChecklistTemplate(db, z.uuid().parse(params.id), await body(req, checklistTemplateSchema)),
}));

export const DELETE = route<P>("user", async ({ db, params }) => {
  await deleteChecklistTemplate(db, z.uuid().parse(params.id));
  return { ok: true };
});
