import { z } from "zod";
import { route } from "@/server/http";
import { addDefaultChecklist, listChecklist } from "@/server/services/checklist";

/** Adds the starter checklist (skips items the event already has). */
export const POST = route<{ id: string }>("user", async ({ db, params, user }) => {
  const id = z.uuid().parse(params.id);
  const added = await addDefaultChecklist(db, user, id);
  return { added, checklist: await listChecklist(db, id) };
});
