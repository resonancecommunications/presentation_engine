import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { sanitizeFilename, type TransitionMode } from "@resonance/shared";
import type { Db } from "@/db/client";
import { events, transitionVideos } from "@/db/schema";
import { AppError, notFound } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { detectFileType } from "@/server/storage/fileTypes";
import { getStorage } from "@/server/storage/storage";
import { logActivity } from "./activity";
import { assertEditable, getEvent } from "./events";
import { notifyReceivers } from "./notify";

/**
 * Transition video played on the screen when the program item changes. Each
 * event has its own (uploaded by an administrator); transition_mode says
 * whether it plays (custom) or not (off).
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

export async function getTransition(db: Db, eventId: string) {
  const [t] = await db.select(columns).from(transitionVideos).where(eq(transitionVideos.eventId, eventId));
  return t ?? null;
}

/** The video an event plays between items, or null (off, or nothing uploaded). */
export async function effectiveTransition(db: Db, eventId: string) {
  const [e] = await db.select({ mode: events.transitionMode }).from(events).where(eq(events.id, eventId));
  if (!e) throw notFound("Event");
  return e.mode === "custom" ? getTransition(db, eventId) : null;
}

/** Uploads (replaces) the event's transition video and turns transitions on (custom). */
export async function uploadTransition(db: Db, user: SessionUser, eventId: string, input: { filename: string; body: ReadableStream<Uint8Array> }) {
  assertEditable(await getEvent(db, eventId));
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
  const key = `transitions/${eventId}/${randomUUID()}`;
  const previous = await getTransition(db, eventId);
  try {
    await db.transaction(async (tx) => {
      if (previous) await tx.delete(transitionVideos).where(eq(transitionVideos.id, previous.id));
      await tx.insert(transitionVideos).values({ eventId, storageKey: key, originalName: filename, mimeType: type.mime, sizeBytes: ingested.sizeBytes, sha256: ingested.sha256, uploadedBy: user.id });
      await tx.update(events).set({ transitionMode: "custom" }).where(eq(events.id, eventId));
      await logActivity(tx, eventId, user.id, "transition.uploaded", { title: filename });
      await storage.commit(ingested.tempId, key);
    });
  } catch (err) {
    await storage.discard(ingested.tempId);
    throw err;
  }
  if (previous) await storage.delete(previous.storageKey).catch(() => {});
  await notifyReceivers(db, eventId);
  return publicView((await getTransition(db, eventId))!);
}

/** Removes the event's transition video; transitions turn off. */
export async function removeTransition(db: Db, user: SessionUser, eventId: string) {
  const t = await getTransition(db, eventId);
  if (!t) throw notFound("Transition video");
  await db.delete(transitionVideos).where(eq(transitionVideos.id, t.id));
  await db.update(events).set({ transitionMode: "off" }).where(eq(events.id, eventId));
  await logActivity(db, eventId, user.id, "transition.removed", { title: t.originalName });
  await getStorage().delete(t.storageKey).catch(() => {});
  await notifyReceivers(db, eventId);
}

/** Custom (play the event's video) or off. Custom needs a video. */
export async function setTransitionMode(db: Db, user: SessionUser, eventId: string, mode: TransitionMode) {
  assertEditable(await getEvent(db, eventId));
  if (mode === "custom" && !(await getTransition(db, eventId))) throw new AppError(422, "no_transition", "Upload the event's transition video first");
  await db.update(events).set({ transitionMode: mode }).where(eq(events.id, eventId));
  await logActivity(db, eventId, user.id, "transition.mode", { mode });
  await notifyReceivers(db, eventId);
  return getEventTransitionInfo(db, eventId);
}

/** What the event's Files page shows. */
export async function getEventTransitionInfo(db: Db, eventId: string) {
  const [e] = await db.select({ mode: events.transitionMode }).from(events).where(eq(events.id, eventId));
  if (!e) throw notFound("Event");
  const own = await getTransition(db, eventId);
  return { mode: e.mode, own: own && publicView(own) };
}

export async function getTransitionById(db: Db, id: string) {
  const [t] = await db.select(columns).from(transitionVideos).where(eq(transitionVideos.id, id));
  if (!t) throw notFound("Transition video");
  return t;
}

export { publicView as transitionPublicView };
