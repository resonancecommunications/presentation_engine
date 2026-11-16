import { z } from "zod";
import { contactInputSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { createContact, listContacts } from "@/server/services/contacts";
import { assertEventAccess } from "@/server/services/members";

type P = { id: string };

/** People at the event (everyone on the event, viewers included). */
export const GET = route<P>("member", async ({ db, params, user }) => {
  const eventId = z.uuid().parse(params.id);
  await assertEventAccess(db, user, eventId);
  return { contacts: await listContacts(db, eventId) };
});

export const POST = route<P>("user", async ({ req, db, params, user }) => {
  const contact = await createContact(db, user, z.uuid().parse(params.id), await body(req, contactInputSchema));
  return json({ contact }, { status: 201 });
});
