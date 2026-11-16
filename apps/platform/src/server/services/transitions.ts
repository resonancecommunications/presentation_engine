import { randomUUID } from "node:crypto";
import { and, eq, isNull, notInArray } from "drizzle-orm";
import { sanitizeFilename, type TransitionMode } from "@resonance/shared";
import type { Db } from "@/db/client";
import { events, transitionVideos } from "@/db/schema";
import { AppError, forbidden, notFound } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { detectFileType } from "@/server/storage/fileTypes";
import { getStorage } from "@/server/storage/storage";
import { logActivity } from "./activity";
import { assertEditable, getEvent } from "./events";
import { notifyReceivers } from "./notify";

/**
 * Transition video played on the screen when the program item changes.
 * Administrators upload a default (event_id null) and, optionally, an event's
 * own. Each event picks: the default, its own, or none (transition_mode).
 */

export const MAX_TRANSITION_BYTES = 200 * 1024 * 1024;

const columns = {
  id: transitionVideos.id,
  eventId: transitionVideos.eventId,
  storageKey: transitionVideos.storageKey,
  originalName: transitionVideos.originalName,
  mimeType: transitionVideos.mimeType,
  sizeBytes: transitionVideos.sizeBytes,
  sha256: transitionVideos.sha256,
  createdAt: transitionVideos.createdAt,
};
export type TransitionVideo = Awaited<ReturnType<typeof getTransition>>;

const publicView = (t: NonNullable<TransitionVideo>) => ({ id: t.id, originalName: t.originalName, mimeType: t.mimeType, sizeBytes: t.sizeBytes, createdAt: t.createdAt });

export async function getTransition(db: Db, eventId: string | null) {
  const [t] = await db
    .select(columns)
    .from(transitionVideos)
    .where(eventId ? eq(transitionVideos.eventId, eventId) : isNull(transitionVideos.eventId));
  return t ?? null;
}

/** The video an event plays between items, or null (off, or nothing uploaded). */
export async function effectiveTransition(db: Db, eventId: string) {
  const [e] = await db.select({ mode: events.transitionMode }).from(events).where(eq(events.id, eventId));
  if (!e) throw notFound("Event");
  if (e.mode === "off") return null;
  return getTransition(db, e.mode === "custom" ? eventId : null);
}

/** Uploads (replaces) the default (eventId null) or an event's own transition video. */
export async function uploadTransition(db: Db, user: SessionUser, eventId: string | null, input: { filename: string; body: ReadableStream<Uint8Array> }) {
  if (eventId) assertEditable(await getEvent(db, eventId));
  const filename = sanitizeFilename(input.filename);
  const storage = getStorage();
  const ingested = await storage.ingest(input.body, MAX_TRANSITION_BYTES);
  let type: ReturnType<typeof detectFileType>;
  try {
    type = detectFileType(filename, ingested.head);
    if (!["video/mp4", "video/x-m4v", "video/quicktime", "video/webm"].includes(type.mime)) throw new AppError(415, "not_a_video", "The transition must be a video (MP4, MOV or WebM)");
  } catch (err) {
    await storage.discard(ingested.tempId);
    throw err;
  }
  const key = `transitions/${eventId ?? "default"}/${randomUUID()}`;
  const previous = await getTransition(db, eventId);
  try {
    await db.transaction(async (tx) => {
      if (previous) await tx.delete(transitionVideos).where(eq(transitionVideos.id, previous.id));
      await tx.insert(transitionVideos).values({
        eventId,
        storageKey: key,
        originalName: filename,
        mimeType: type.mime,
        sizeBytes: ingested.sizeBytes,
        sha256: ingested.sha256,
        uploadedBy: user.id,
      });
      if (eventId) {
        await tx.update(events).set({ transitionMode: "custom" }).where(eq(events.id, eventId));
        await logActivity(tx, eventId, user.id, "transition.uploaded", { title: filename });
      }
      await storage.commit(ingested.tempId, key);
    });
  } catch (err) {
    await storage.discard(ingested.tempId);
    throw err;
  }
  if (previous) await storage.delete(previous.storageKey).catch(() => {});
  await notifyAffected(db, eventId);
  return publicView((await getTransition(db, eventId))!);
}

export async function removeTransition(db: Db, user: SessionUser, eventId: string | null) {
  const t = await getTransition(db, eventId);
  if (!t) throw notFound("Transition video");
  await db.delete(transitionVideos).where(eq(transitionVideos.id, t.id));
  if (eventId) {
    await db.update(events).set({ transitionMode: "default" }).where(and(eq(events.id, eventId), eq(events.transitionMode, "custom")));
    await logActivity(db, eventId, user.id, "transition.removed", { title: t.originalName });
  }
  await getStorage().delete(t.storageKey).catch(() => {});
  await notifyAffected(db, eventId);
}

/** Administrators: any mode. Coordinators: the default or off (the event's own video is the administrator's choice). */
export async function setTransitionMode(db: Db, user: SessionUser, eventId: string, mode: TransitionMode) {
  const event = await getEvent(db, eventId);
  assertEditable(event);
  if (mode === "custom") {
    if (user.role !== "admin") throw forbidden("Only administrators choose the event's own transition video");
    if (!(await getTransition(db, eventId))) throw new AppError(422, "no_transition", "Upload the event's own transition video first");
  }
  await db.update(events).set({ transitionMode: mode }).where(eq(events.id, eventId));
  await logActivity(db, eventId, user.id, "transition.mode", { mode });
  await notifyReceivers(db, eventId);
  return getEventTransitionInfo(db, eventId);
}

/** What the event's Presentation tab shows. */
export async function getEventTransitionInfo(db: Db, eventId: string) {
  const [e] = await db.select({ mode: events.transitionMode }).from(events).where(eq(events.id, eventId));
  if (!e) throw notFound("Event");
  const [own, def] = await Promise.all([getTransition(db, eventId), getTransition(db, null)]);
  return { mode: e.mode, own: own && publicView(own), default: def && publicView(def) };
}

/** Computers sync again when the video they play changes. */
async function notifyAffected(db: Db, eventId: string | null) {
  if (eventId) return notifyReceivers(db, eventId);
  const using = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.transitionMode, "default"), notInArray(events.status, ["completed", "archived"])));
  for (const e of using) await notifyReceivers(db, e.id);
}

export async function getTransitionById(db: Db, id: string) {
  const [t] = await db.select(columns).from(transitionVideos).where(eq(transitionVideos.id, id));
  if (!t) throw notFound("Transition video");
  return t;
}

export { publicView as transitionPublicView };
