import { asc, eq, max } from "drizzle-orm";
import type { ChecklistArt, ChecklistTemplateInput } from "@resonance/shared";
import type { Db } from "@/db/client";
import { checklistTemplates } from "@/db/schema";
import { AppError, notFound } from "@/server/errors";
import { getStorage } from "@/server/storage/storage";
import { PHOTO_TYPES } from "./reports";

type Row = typeof checklistTemplates.$inferSelect;

/** What the browser gets: no storage keys; the uploaded image as a URL that changes when it is replaced. */
const toPublic = ({ imageKey, imageMime, imageUpdatedAt, ...t }: Row) => ({
  ...t,
  imageUrl: imageKey && imageUpdatedAt ? `/api/checklist-templates/${t.id}/image?v=${imageUpdatedAt.getTime()}` : null,
});

/** Checklists by type of event (Checklists page), in their display order. */
export async function listChecklistTemplates(db: Db) {
  const rows = await db.select().from(checklistTemplates).orderBy(asc(checklistTemplates.displayOrder), asc(checklistTemplates.createdAt));
  return rows.map(toPublic);
}

async function getRow(db: Db, id: string) {
  const [row] = await db.select().from(checklistTemplates).where(eq(checklistTemplates.id, id));
  if (!row) throw notFound("Checklist template");
  return row;
}

export async function getChecklistTemplate(db: Db, id: string) {
  return toPublic(await getRow(db, id));
}

export async function createChecklistTemplate(db: Db, input: ChecklistTemplateInput, art: ChecklistArt | null = null) {
  const [m] = await db.select({ m: max(checklistTemplates.displayOrder) }).from(checklistTemplates);
  const [row] = await db
    .insert(checklistTemplates)
    .values({ name: input.name, description: input.description, items: input.items, art, displayOrder: (m?.m ?? -1) + 1 })
    .returning();
  return toPublic(row!);
}

export async function updateChecklistTemplate(db: Db, id: string, input: ChecklistTemplateInput) {
  const [row] = await db
    .update(checklistTemplates)
    .set({ name: input.name, description: input.description, items: input.items, updatedAt: new Date() })
    .where(eq(checklistTemplates.id, id))
    .returning();
  if (!row) throw notFound("Checklist template");
  return toPublic(row);
}

export async function deleteChecklistTemplate(db: Db, id: string) {
  const deleted = await db.delete(checklistTemplates).where(eq(checklistTemplates.id, id)).returning({ imageKey: checklistTemplates.imageKey });
  if (!deleted.length) throw notFound("Checklist template");
  if (deleted[0]!.imageKey) await getStorage().delete(deleted[0]!.imageKey).catch(() => {});
}

/** Picks a built-in illustration (null: chosen from the name) and drops an uploaded image. */
export async function setChecklistTemplateArt(db: Db, id: string, art: ChecklistArt | null) {
  const row = await getRow(db, id);
  const [updated] = await db
    .update(checklistTemplates)
    .set({ art, imageKey: null, imageMime: null, imageUpdatedAt: null, updatedAt: new Date() })
    .where(eq(checklistTemplates.id, id))
    .returning();
  if (row.imageKey) await getStorage().delete(row.imageKey).catch(() => {});
  return toPublic(updated!);
}

export const MAX_TEMPLATE_IMAGE_BYTES = 4 * 1024 * 1024;

/** Uploads the template's own image (JPEG, PNG or WebP; the browser sends it cropped to the card's shape). */
export async function setChecklistTemplateImage(db: Db, id: string, body: ReadableStream<Uint8Array>) {
  const row = await getRow(db, id);
  const storage = getStorage();
  const ingested = await storage.ingest(body, MAX_TEMPLATE_IMAGE_BYTES);
  const type = PHOTO_TYPES.find((t) => t.test(ingested.head));
  if (!type) {
    await storage.discard(ingested.tempId);
    throw new AppError(415, "unsupported_image", "Images must be JPEG, PNG or WebP");
  }
  const key = `checklist-templates/${id}/${crypto.randomUUID()}`;
  try {
    await storage.commit(ingested.tempId, key);
  } catch (err) {
    await storage.discard(ingested.tempId).catch(() => {});
    throw err;
  }
  const [updated] = await db
    .update(checklistTemplates)
    .set({ imageKey: key, imageMime: type.mime, imageUpdatedAt: new Date(), updatedAt: new Date() })
    .where(eq(checklistTemplates.id, id))
    .returning();
  if (row.imageKey) await storage.delete(row.imageKey).catch(() => {});
  return toPublic(updated!);
}

export async function getChecklistTemplateImage(db: Db, id: string) {
  const row = await getRow(db, id);
  if (!row.imageKey || !row.imageMime) throw notFound("Image");
  return { mime: row.imageMime, stream: getStorage().read(row.imageKey) };
}
