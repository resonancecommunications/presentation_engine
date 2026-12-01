import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { reportNotes, reportPhotos, users } from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import { AppError, notFound } from "@/server/errors";
import { getStorage } from "@/server/storage/storage";
import { logActivity } from "./activity";
import { assertEditable, getEvent } from "./events";

/**
 * Event report: the coordinator's notes and photos, per event day and for the
 * whole event. Timings, delays and the checklist come from the workspace data
 * (the report page computes them with the shared timeline). Days are
 * "YYYY-MM-DD" in the venue's time zone, as the browser shows them; "" is the
 * whole event.
 */

export const reportDaySchema = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Day must be YYYY-MM-DD");
export const reportNoteSchema = z.object({ day: reportDaySchema, body: z.string().max(20_000) });
export const reportPhotoPatchSchema = z.object({ caption: z.string().trim().max(500).nullable().optional(), day: reportDaySchema.optional() });

/** Report photos: images browsers display everywhere (iOS converts HEIC to JPEG on upload). */
export const MAX_REPORT_PHOTO_BYTES = 20 * 1024 * 1024;
export const PHOTO_TYPES: { mime: string; test: (b: Buffer) => boolean }[] = [
  { mime: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/webp", test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
];

const photoKey = (eventId: string, photoId: string) => `reports/${eventId}/${photoId}`;

export async function getReport(db: Db, eventId: string) {
  await getEvent(db, eventId);
  const notes = await db
    .select({ day: reportNotes.day, body: reportNotes.body, updatedAt: reportNotes.updatedAt, updatedByName: users.name })
    .from(reportNotes)
    .leftJoin(users, eq(users.id, reportNotes.updatedBy))
    .where(eq(reportNotes.eventId, eventId))
    .orderBy(asc(reportNotes.day));
  const photos = await db
    .select({
      id: reportPhotos.id,
      day: reportPhotos.day,
      caption: reportPhotos.caption,
      mimeType: reportPhotos.mimeType,
      sizeBytes: reportPhotos.sizeBytes,
      createdAt: reportPhotos.createdAt,
      uploadedByName: users.name,
    })
    .from(reportPhotos)
    .leftJoin(users, eq(users.id, reportPhotos.uploadedBy))
    .where(eq(reportPhotos.eventId, eventId))
    .orderBy(asc(reportPhotos.day), asc(reportPhotos.createdAt));
  return { notes, photos };
}

/** Saves (or clears, when empty) the note for a day or for the whole event. */
export async function saveReportNote(db: Db, user: SessionUser, eventId: string, input: z.infer<typeof reportNoteSchema>) {
  assertEditable(await getEvent(db, eventId));
  const body = input.body.trim();
  await db.transaction(async (tx) => {
    if (!body) {
      await tx.delete(reportNotes).where(and(eq(reportNotes.eventId, eventId), eq(reportNotes.day, input.day)));
    } else {
      await tx
        .insert(reportNotes)
        .values({ eventId, day: input.day, body, updatedBy: user.id })
        .onConflictDoUpdate({ target: [reportNotes.eventId, reportNotes.day], set: { body, updatedBy: user.id, updatedAt: new Date() } });
    }
    await logActivity(tx, eventId, user.id, "report.note_saved", { day: input.day || null });
  });
  return getReport(db, eventId);
}

export async function addReportPhoto(db: Db, user: SessionUser, eventId: string, day: string, body: ReadableStream<Uint8Array>) {
  assertEditable(await getEvent(db, eventId));
  reportDaySchema.parse(day);
  const storage = getStorage();
  const ingested = await storage.ingest(body, MAX_REPORT_PHOTO_BYTES);
  const type = PHOTO_TYPES.find((t) => t.test(ingested.head));
  if (!type) {
    await storage.discard(ingested.tempId);
    throw new AppError(415, "unsupported_photo", "Photos must be JPEG, PNG or WebP images");
  }
  const id = crypto.randomUUID();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(reportPhotos).values({ id, eventId, day, storageKey: photoKey(eventId, id), mimeType: type.mime, sizeBytes: ingested.sizeBytes, uploadedBy: user.id });
      await storage.commit(ingested.tempId, photoKey(eventId, id));
      await logActivity(tx, eventId, user.id, "report.photo_added", { day: day || null });
    });
  } catch (err) {
    await storage.discard(ingested.tempId).catch(() => {});
    throw err;
  }
  return id;
}

async function getPhoto(db: Db, eventId: string, photoId: string) {
  const [p] = await db.select().from(reportPhotos).where(and(eq(reportPhotos.id, photoId), eq(reportPhotos.eventId, eventId)));
  if (!p) throw notFound("Photo");
  return p;
}

export async function updateReportPhoto(db: Db, user: SessionUser, eventId: string, photoId: string, patch: z.infer<typeof reportPhotoPatchSchema>) {
  assertEditable(await getEvent(db, eventId));
  await getPhoto(db, eventId, photoId);
  await db
    .update(reportPhotos)
    .set({ ...(patch.caption !== undefined ? { caption: patch.caption || null } : {}), ...(patch.day !== undefined ? { day: patch.day } : {}) })
    .where(eq(reportPhotos.id, photoId));
}

export async function deleteReportPhoto(db: Db, user: SessionUser, eventId: string, photoId: string) {
  assertEditable(await getEvent(db, eventId));
  const p = await getPhoto(db, eventId, photoId);
  await db.transaction(async (tx) => {
    await tx.delete(reportPhotos).where(eq(reportPhotos.id, photoId));
    await logActivity(tx, eventId, user.id, "report.photo_removed", { day: p.day || null });
  });
  await getStorage().delete(p.storageKey).catch(() => {});
}

export async function getReportPhotoContent(db: Db, eventId: string, photoId: string) {
  const p = await getPhoto(db, eventId, photoId);
  return { photo: p, stream: getStorage().read(p.storageKey) };
}
