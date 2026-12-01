import { z } from "zod";
import { body, route } from "@/server/http";
import { addDefaultChecklist, listChecklist } from "@/server/services/checklist";
import { getChecklistTemplate } from "@/server/services/checklistTemplates";

const applySchema = z.object({ templateId: z.uuid().optional() });

/**
 * Adds a starter checklist: the chosen template's items (Checklists page), or
 * the general list without one. Skips items the event already has.
 */
export const POST = route<{ id: string }>("user", async ({ req, db, params, user }) => {
  const id = z.uuid().parse(params.id);
  const { templateId } = (req.headers.get("content-type") ?? "").includes("application/json") ? await body(req, applySchema) : {};
  const template = templateId ? await getChecklistTemplate(db, templateId) : null;
  const added = await addDefaultChecklist(db, user, id, template ? { items: template.items, name: template.name } : undefined);
  return { added, checklist: await listChecklist(db, id) };
});
