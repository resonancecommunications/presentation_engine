import { CHECKLIST_ART, checklistTemplateSchema } from "@resonance/shared";
import { z } from "zod";
import { body, json, route } from "@/server/http";
import { createChecklistTemplate, listChecklistTemplates } from "@/server/services/checklistTemplates";

/** Checklists by type of event, for the Checklists page and "Add starter checklist". */
export const GET = route("user", async ({ db }) => ({ templates: await listChecklistTemplates(db) }));

export const POST = route("user", async ({ req, db }) => {
  // Duplicate keeps the original's illustration (`art`).
  const input = await body(req, checklistTemplateSchema.extend({ art: z.enum(CHECKLIST_ART).nullable().optional() }));
  const template = await createChecklistTemplate(db, input, input.art ?? null);
  return json({ template }, { status: 201 });
});
