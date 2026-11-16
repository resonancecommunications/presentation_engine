import { z } from "zod";
import { contactOrderSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { reorderContacts } from "@/server/services/contacts";

export const PUT = route<{ id: string }>("user", async ({ req, db, params }) => ({
  contacts: await reorderContacts(db, z.uuid().parse(params.id), (await body(req, contactOrderSchema)).contactIds),
}));
