import { and, asc, eq, max } from "drizzle-orm";
import { DEFAULT_CHECKLIST, type ChecklistSection, type ChecklistTemplateItem } from "@resonance/shared";
import type { Db } from "@/db/client";
import { checklistItems, users } from "@/db/schema";
import { notFound } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { logActivity } from "./activity";
import { assertEditable, getEvent } from "./events";

const SECTION_ORDER: Record<ChecklistSection, number> = { before: 0, during: 1, after: 2 };

export async function listChecklist(db: Db, eventId: string) {
  const rows = await db
    .select({
      id: checklistItems.id,
      section: checklistItems.section,
      title: checklistItems.title,
      done: checklistItems.done,
      doneAt: checklistItems.doneAt,
      doneByName: users.name,
      displayOrder: checklistItems.displayOrder,
    })
    .from(checklistItems)
    .leftJoin(users, eq(users.id, checklistItems.doneBy))
    .where(eq(checklistItems.eventId, eventId))
    .orderBy(asc(checklistItems.displayOrder), asc(checklistItems.createdAt));
  return rows.sort((a, b) => SECTION_ORDER[a.section] - SECTION_ORDER[b.section] || a.displayOrder - b.displayOrder);
}

async function nextOrder(db: Db, eventId: string) {
  const [r] = await db.select({ m: max(checklistItems.displayOrder) }).from(checklistItems).where(eq(checklistItems.eventId, eventId));
  return (r?.m ?? -1) + 1;
}

export async function addChecklistItem(db: Db, user: SessionUser, eventId: string, title: string, section: ChecklistSection) {
  assertEditable(await getEvent(db, eventId));
  const [row] = await db
    .insert(checklistItems)
    .values({ eventId, title, section, displayOrder: await nextOrder(db, eventId) })
    .returning({ id: checklistItems.id });
  await logActivity(db, eventId, user.id, "checklist.added", { title });
  return row!.id;
}

/** Adds a starter checklist (a template's items, or the general list), skipping titles the event already has. */
export async function addDefaultChecklist(db: Db, user: SessionUser, eventId: string, template?: { items: ChecklistTemplateItem[]; name: string }) {
  assertEditable(await getEvent(db, eventId));
  const existing = new Set((await listChecklist(db, eventId)).map((i) => i.title.toLowerCase()));
  const seen = new Set<string>();
  const toAdd = (template?.items ?? DEFAULT_CHECKLIST).filter(
    (d) => !existing.has(d.title.toLowerCase()) && !seen.has(d.title.toLowerCase()) && seen.add(d.title.toLowerCase()),
  );
  let order = await nextOrder(db, eventId);
  if (toAdd.length) {
    await db.insert(checklistItems).values(toAdd.map((d) => ({ eventId, section: d.section, title: d.title, displayOrder: order++ })));
    await logActivity(db, eventId, user.id, "checklist.template_added", { count: toAdd.length, ...(template ? { template: template.name } : {}) });
  }
  return toAdd.length;
}

export async function updateChecklistItem(
  db: Db,
  user: SessionUser,
  eventId: string,
  itemId: string,
  patch: { title?: string; section?: ChecklistSection; done?: boolean },
  at: Date = new Date(),
  details: Record<string, unknown> = {},
) {
  assertEditable(await getEvent(db, eventId));
  const [current] = await db
    .select()
    .from(checklistItems)
    .where(and(eq(checklistItems.id, itemId), eq(checklistItems.eventId, eventId)));
  if (!current) throw notFound("Checklist item");
  const doneChange =
    patch.done === undefined || patch.done === current.done
      ? {}
      : patch.done
        ? { done: true, doneBy: user.id, doneAt: at, doneChangedAt: at }
        : { done: false, doneBy: null, doneAt: null, doneChangedAt: at };
  await db
    .update(checklistItems)
    .set({ ...(patch.title ? { title: patch.title } : {}), ...(patch.section ? { section: patch.section } : {}), ...doneChange })
    .where(eq(checklistItems.id, itemId));
  if ("done" in doneChange) {
    await logActivity(db, eventId, user.id, patch.done ? "checklist.checked" : "checklist.unchecked", { title: current.title, ...details });
  }
}

export async function deleteChecklistItem(db: Db, user: SessionUser, eventId: string, itemId: string) {
  assertEditable(await getEvent(db, eventId));
  const deleted = await db
    .delete(checklistItems)
    .where(and(eq(checklistItems.id, itemId), eq(checklistItems.eventId, eventId)))
    .returning({ title: checklistItems.title });
  if (!deleted.length) throw notFound("Checklist item");
  await logActivity(db, eventId, user.id, "checklist.removed", { title: deleted[0]!.title });
}
