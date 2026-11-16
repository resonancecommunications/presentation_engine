import { asc, eq, max } from "drizzle-orm";
import type { ContactInput } from "@resonance/shared";
import type { Db, DbOrTx } from "@/db/client";
import { eventContacts } from "@/db/schema";
import { invalidState, notFound } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { logActivity } from "./activity";
import { assertEditable, getEvent } from "./events";

/** People at the event and their roles (typed in by staff; read by everyone on the event). */

const columns = {
  id: eventContacts.id,
  name: eventContacts.name,
  role: eventContacts.role,
  organization: eventContacts.organization,
  phone: eventContacts.phone,
  email: eventContacts.email,
  notes: eventContacts.notes,
  sortOrder: eventContacts.sortOrder,
};

export async function listContacts(db: DbOrTx, eventId: string) {
  return db.select(columns).from(eventContacts).where(eq(eventContacts.eventId, eventId)).orderBy(asc(eventContacts.sortOrder), asc(eventContacts.createdAt));
}

async function editableContact(db: Db, eventId: string, contactId: string) {
  assertEditable(await getEvent(db, eventId));
  const [c] = await db.select({ id: eventContacts.id, eventId: eventContacts.eventId, name: eventContacts.name }).from(eventContacts).where(eq(eventContacts.id, contactId));
  if (!c || c.eventId !== eventId) throw notFound("Contact");
  return c;
}

export async function createContact(db: Db, user: SessionUser, eventId: string, input: ContactInput) {
  assertEditable(await getEvent(db, eventId));
  const [{ last } = { last: null }] = await db.select({ last: max(eventContacts.sortOrder) }).from(eventContacts).where(eq(eventContacts.eventId, eventId));
  const [contact] = await db
    .insert(eventContacts)
    .values({ eventId, name: input.name, role: input.role ?? "", organization: input.organization ?? null, phone: input.phone ?? null, email: input.email ?? null, notes: input.notes ?? null, sortOrder: (last ?? -1) + 1 })
    .returning(columns);
  await logActivity(db, eventId, user.id, "contact.added", { name: input.name, role: input.role || undefined });
  return contact!;
}

export async function updateContact(db: Db, user: SessionUser, eventId: string, contactId: string, input: Partial<ContactInput>) {
  await editableContact(db, eventId, contactId);
  const patch = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  if (!Object.keys(patch).length) throw invalidState("Nothing to change");
  const [contact] = await db
    .update(eventContacts)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(eventContacts.id, contactId))
    .returning(columns);
  await logActivity(db, eventId, user.id, "contact.updated", { name: contact!.name });
  return contact!;
}

export async function deleteContact(db: Db, user: SessionUser, eventId: string, contactId: string) {
  const c = await editableContact(db, eventId, contactId);
  await db.delete(eventContacts).where(eq(eventContacts.id, contactId));
  await logActivity(db, eventId, user.id, "contact.removed", { name: c.name });
}

export async function reorderContacts(db: Db, eventId: string, contactIds: string[]) {
  assertEditable(await getEvent(db, eventId));
  const current = await listContacts(db, eventId);
  const known = new Set(current.map((c) => c.id));
  if (contactIds.length !== current.length || contactIds.some((id) => !known.has(id))) throw invalidState("The list of contacts changed. Reload and try again.");
  await db.transaction(async (tx) => {
    for (const [i, id] of contactIds.entries()) await tx.update(eventContacts).set({ sortOrder: i }).where(eq(eventContacts.id, id));
  });
  return listContacts(db, eventId);
}
