import { z } from "zod";
import { contactUpdateSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteContact, updateContact } from "@/server/services/contacts";

type P = { id: string; contactId: string };

export const PATCH = route<P>("user", async ({ req, db, params, user }) => ({
  contact: await updateContact(db, user, z.uuid().parse(params.id), z.uuid().parse(params.contactId), await body(req, contactUpdateSchema)),
}));

export const DELETE = route<P>("user", async ({ db, params, user }) => {
  await deleteContact(db, user, z.uuid().parse(params.id), z.uuid().parse(params.contactId));
});
