import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  LINK_MIME,
  MANIFEST_VERSION,
  sanitizeFilename,
  FILE_CATEGORY_LABELS,
  type EventManifest,
} from "@resonance/shared";
import type { Db, DbOrTx } from "@/db/client";
import {
  deviceFileStatus,
  devices,
  eventFiles,
  fileVersions,
  programItemFiles,
  programItems,
  users,
} from "@/db/schema";
import { conflict, invalidState, notFound } from "@/server/errors";
import type { SessionUser } from "@/server/auth/session";
import { detectFileType } from "@/server/storage/fileTypes";
import { getStorage, maxUploadBytes } from "@/server/storage/storage";
import { logActivity } from "./activity";
import { assertEditable, getEvent } from "./events";
import { listItems } from "./programItems";
import { notifyReceivers } from "./notify";
import { effectiveTransition } from "./transitions";

const storageKey = (eventId: string, fileId: string, version: number) => `events/${eventId}/${fileId}/v${version}`;

interface UploadInput {
  filename: string;
  body: ReadableStream<Uint8Array>;
  /** Overrides the display name (defaults to the filename). */
  displayName?: string;
}

/**
 * Streams the body into storage while hashing it, validates the type from
 * extension + content, then records it. The storage commit happens inside the
 * DB transaction so a failed move rolls the record back.
 */
async function ingestAndValidate(input: UploadInput) {
  const filename = sanitizeFilename(input.filename);
  const storage = getStorage();
  const ingested = await storage.ingest(input.body, maxUploadBytes());
  try {
    const type = detectFileType(filename, ingested.head);
    return { filename, type, ingested, storage };
  } catch (err) {
    await storage.discard(ingested.tempId);
    throw err;
  }
}

export async function uploadNewFile(db: Db, user: SessionUser, eventId: string, input: UploadInput) {
  assertEditable(await getEvent(db, eventId));
  const { filename, type, ingested, storage } = await ingestAndValidate(input);
  try {
    const fileId = await db.transaction(async (tx) => {
      const [file] = await tx
        .insert(eventFiles)
        .values({ eventId, displayName: input.displayName ?? filename, category: type.category, currentVersion: 1, createdBy: user.id })
        .returning({ id: eventFiles.id });
      const key = storageKey(eventId, file!.id, 1);
      await tx.insert(fileVersions).values({
        fileId: file!.id,
        version: 1,
        originalName: filename,
        mimeType: type.mime,
        sizeBytes: ingested.sizeBytes,
        sha256: ingested.sha256,
        storageKey: key,
        uploadedBy: user.id,
      });
      await logActivity(tx, eventId, user.id, "file.uploaded", {
        fileId: file!.id,
        title: filename,
        category: type.category,
        sizeBytes: ingested.sizeBytes,
      });
      await storage.commit(ingested.tempId, key);
      return file!.id;
    });
    await notifyReceivers(db, eventId);
    return getFile(db, fileId);
  } catch (err) {
    await storage.discard(ingested.tempId);
    throw err;
  }
}

export async function uploadNewVersion(db: Db, user: SessionUser, fileId: string, input: UploadInput) {
  const file = await getFileRow(db, fileId);
  assertEditable(await getEvent(db, file.eventId));
  const { filename, type, ingested, storage } = await ingestAndValidate(input);
  try {
    await db.transaction(async (tx) => {
      // Lock the file row so concurrent uploads get distinct version numbers.
      const [locked] = await tx.select().from(eventFiles).where(eq(eventFiles.id, fileId)).for("update");
      if (!locked) throw notFound("File");
      if (type.category !== locked.category) {
        throw invalidState(
          `A new version must be the same kind of file (${FILE_CATEGORY_LABELS[locked.category]}), got ${FILE_CATEGORY_LABELS[type.category]}`,
        );
      }
      const [current] = await tx
        .select({ sha256: fileVersions.sha256 })
        .from(fileVersions)
        .where(and(eq(fileVersions.fileId, fileId), eq(fileVersions.version, locked.currentVersion)));
      if (current?.sha256 === ingested.sha256) {
        throw conflict("This file is identical to the current version");
      }
      const version = locked.currentVersion + 1;
      const key = storageKey(locked.eventId, fileId, version);
      await tx.insert(fileVersions).values({
        fileId,
        version,
        originalName: filename,
        mimeType: type.mime,
        sizeBytes: ingested.sizeBytes,
        sha256: ingested.sha256,
        storageKey: key,
        uploadedBy: user.id,
      });
      await tx.update(eventFiles).set({ currentVersion: version, updatedAt: new Date() }).where(eq(eventFiles.id, fileId));
      await logActivity(tx, locked.eventId, user.id, "file.version_uploaded", {
        fileId,
        title: locked.displayName,
        version,
        sizeBytes: ingested.sizeBytes,
      });
      await storage.commit(ingested.tempId, key);
    });
    await notifyReceivers(db, file.eventId);
    return getFile(db, fileId);
  } catch (err) {
    await storage.discard(ingested.tempId);
    throw err;
  }
}

async function getFileRow(db: DbOrTx, fileId: string) {
  const [file] = await db.select().from(eventFiles).where(eq(eventFiles.id, fileId)).limit(1);
  if (!file) throw notFound("File");
  return file;
}

const versionColumns = {
  version: fileVersions.version,
  originalName: fileVersions.originalName,
  mimeType: fileVersions.mimeType,
  sizeBytes: fileVersions.sizeBytes,
  sha256: fileVersions.sha256,
  uploadedAt: fileVersions.uploadedAt,
  uploadedByName: users.name,
};

/** File with its full version history. */
export async function getFile(db: DbOrTx, fileId: string) {
  const file = await getFileRow(db, fileId);
  const versions = await db
    .select(versionColumns)
    .from(fileVersions)
    .leftJoin(users, eq(users.id, fileVersions.uploadedBy))
    .where(eq(fileVersions.fileId, fileId))
    .orderBy(desc(fileVersions.version));
  const links = await db
    .select({ itemId: programItemFiles.itemId })
    .from(programItemFiles)
    .where(eq(programItemFiles.fileId, fileId));
  return {
    ...file,
    current: versions.find((v) => v.version === file.currentVersion)!,
    versions,
    itemIds: links.map((l) => l.itemId),
  };
}

/** Event files with current version, item links and per-device sync state. */
export async function listFiles(db: DbOrTx, eventId: string) {
  const rows = await db
    .select({
      id: eventFiles.id,
      eventId: eventFiles.eventId,
      displayName: eventFiles.displayName,
      category: eventFiles.category,
      currentVersion: eventFiles.currentVersion,
      createdAt: eventFiles.createdAt,
      updatedAt: eventFiles.updatedAt,
      current: versionColumns,
    })
    .from(eventFiles)
    .innerJoin(
      fileVersions,
      and(eq(fileVersions.fileId, eventFiles.id), eq(fileVersions.version, eventFiles.currentVersion)),
    )
    .leftJoin(users, eq(users.id, fileVersions.uploadedBy))
    .where(eq(eventFiles.eventId, eventId))
    .orderBy(asc(eventFiles.category), asc(eventFiles.displayName));

  const ids = rows.map((r) => r.id);
  const links = ids.length
    ? await db
        .select({ fileId: programItemFiles.fileId, itemId: programItemFiles.itemId })
        .from(programItemFiles)
        .where(inArray(programItemFiles.fileId, ids))
    : [];
  const sync = ids.length
    ? await db
        .select({
          fileId: deviceFileStatus.fileId,
          deviceId: deviceFileStatus.deviceId,
          deviceName: devices.name,
          version: deviceFileStatus.version,
          status: deviceFileStatus.status,
          error: deviceFileStatus.error,
          reportedAt: deviceFileStatus.reportedAt,
        })
        .from(deviceFileStatus)
        .innerJoin(devices, eq(devices.id, deviceFileStatus.deviceId))
        .where(and(inArray(deviceFileStatus.fileId, ids), isNull(devices.revokedAt)))
    : [];

  return rows.map((r) => ({
    ...r,
    itemIds: links.filter((l) => l.fileId === r.id).map((l) => l.itemId),
    sync: sync
      .filter((s) => s.fileId === r.id)
      .map(({ fileId: _f, ...s }) => ({ ...s, isCurrent: s.version === r.currentVersion })),
  }));
}

export async function renameFile(db: Db, user: SessionUser, fileId: string, displayName: string) {
  const file = await getFileRow(db, fileId);
  assertEditable(await getEvent(db, file.eventId));
  await db.transaction(async (tx) => {
    await tx.update(eventFiles).set({ displayName, updatedAt: new Date() }).where(eq(eventFiles.id, fileId));
    await logActivity(tx, file.eventId, user.id, "file.renamed", { fileId, from: file.displayName, to: displayName });
  });
  await notifyReceivers(db, file.eventId);
  return getFile(db, fileId);
}

export async function deleteFile(db: Db, user: SessionUser, fileId: string) {
  const file = await getFileRow(db, fileId);
  assertEditable(await getEvent(db, file.eventId));
  const versions = await db.select({ key: fileVersions.storageKey }).from(fileVersions).where(eq(fileVersions.fileId, fileId));
  await db.transaction(async (tx) => {
    await tx.delete(eventFiles).where(eq(eventFiles.id, fileId));
    await logActivity(tx, file.eventId, user.id, "file.deleted", { fileId, title: file.displayName });
  });
  const storage = getStorage();
  await Promise.all(versions.map((v) => storage.delete(v.key).catch(() => {})));
  await notifyReceivers(db, file.eventId);
}

/** Replaces the ordered list of files assigned to a program item. */
export async function setItemFiles(db: Db, user: SessionUser, eventId: string, itemId: string, fileIds: string[]) {
  assertEditable(await getEvent(db, eventId));
  const [item] = await db
    .select({ id: programItems.id, title: programItems.title })
    .from(programItems)
    .where(and(eq(programItems.id, itemId), eq(programItems.eventId, eventId)));
  if (!item) throw notFound("Program item");
  const unique = [...new Set(fileIds)];
  if (unique.length) {
    const owned = await db
      .select({ id: eventFiles.id })
      .from(eventFiles)
      .where(and(eq(eventFiles.eventId, eventId), inArray(eventFiles.id, unique)));
    if (owned.length !== unique.length) throw invalidState("All files must belong to this event");
  }
  await db.transaction(async (tx) => {
    await tx.delete(programItemFiles).where(eq(programItemFiles.itemId, itemId));
    if (unique.length) {
      await tx.insert(programItemFiles).values(unique.map((fileId, i) => ({ itemId, fileId, displayOrder: i })));
    }
    await logActivity(tx, eventId, user.id, "item.files_changed", { itemId, title: item.title, fileCount: unique.length });
  });
  await notifyReceivers(db, eventId);
  return { itemId, fileIds: unique };
}

/** item id -> ordered file ids, for every item of the event. */
export async function itemFileMap(db: DbOrTx, eventId: string): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ itemId: programItemFiles.itemId, fileId: programItemFiles.fileId })
    .from(programItemFiles)
    .innerJoin(programItems, eq(programItems.id, programItemFiles.itemId))
    .where(eq(programItems.eventId, eventId))
    .orderBy(asc(programItemFiles.itemId), asc(programItemFiles.displayOrder));
  const map = new Map<string, string[]>();
  for (const r of rows) map.set(r.itemId, [...(map.get(r.itemId) ?? []), r.fileId]);
  return map;
}

/** Resolves a version (current by default) for download. */
export async function getVersionForDownload(db: Db, fileId: string, version?: number) {
  const file = await getFileRow(db, fileId);
  const [v] = await db
    .select()
    .from(fileVersions)
    .where(and(eq(fileVersions.fileId, fileId), eq(fileVersions.version, version ?? file.currentVersion)));
  if (!v) throw notFound("File version");
  return { file, version: v };
}

/**
 * The event manifest consumed by the presentation receiver: everything it
 * needs to prepare the event locally. `revision` changes whenever the files or
 * program structure change (not on live status changes), so a receiver can
 * cheaply tell whether it must re-sync.
 */
export async function buildManifest(db: Db, eventId: string): Promise<EventManifest> {
  const event = await getEvent(db, eventId);
  const items = await listItems(db, eventId);
  const links = await itemFileMap(db, eventId);
  const files = await listFiles(db, eventId);
  const required = new Set([...links.values()].flat());
  const t = await effectiveTransition(db, eventId);
  const transition = t ? { id: t.id, mimeType: t.mimeType, sizeBytes: t.sizeBytes, sha256: t.sha256, downloadUrl: `/api/transitions/${t.id}/content` } : null;

  const body = {
    event: {
      id: event.id,
      title: event.title,
      venue: event.venue,
      startsAt: event.startsAt.toISOString(),
      endsAt: event.endsAt.toISOString(),
      status: event.status,
    },
    items: items.map((i) => ({
      id: i.id,
      title: i.title,
      plannedStart: i.plannedStart.toISOString(),
      durationMinutes: i.durationMinutes,
      displayOrder: i.displayOrder,
      status: i.status,
      fileIds: links.get(i.id) ?? [],
    })),
    files: files.map((f) => ({
      fileId: f.id,
      displayName: f.displayName,
      category: f.category,
      version: f.currentVersion,
      originalName: f.current.originalName,
      mimeType: f.current.mimeType,
      sizeBytes: f.current.sizeBytes,
      sha256: f.current.sha256,
      required: required.has(f.id),
      downloadUrl: `/api/files/${f.id}/content?version=${f.currentVersion}`,
    })),
  };
  const revisionSource = JSON.stringify({
    event: { ...body.event, status: undefined },
    items: body.items.map((i) => ({ ...i, status: undefined })),
    files: body.files,
    transition,
  });
  return {
    manifestVersion: MANIFEST_VERSION,
    revision: createHash("sha256").update(revisionSource).digest("hex").slice(0, 32),
    generatedAt: new Date().toISOString(),
    ...body,
    transition,
  };
}

/**
 * Live website links are stored as tiny link files whose content is the URL,
 * so versions, checksums, sync and verification work exactly like uploads.
 */
const linkBody = (url: string) => new Response(url).body!;
const linkFilename = (title: string) => `${sanitizeFilename(title).replace(/\.url$/i, "").slice(0, 200) || "link"}.url`;

export async function createLink(db: Db, user: SessionUser, eventId: string, title: string, url: string) {
  return uploadNewFile(db, user, eventId, { filename: linkFilename(title), body: linkBody(url), displayName: title });
}

export async function updateLink(db: Db, user: SessionUser, fileId: string, url: string) {
  const file = await getFileRow(db, fileId);
  const [v] = await db
    .select({ mimeType: fileVersions.mimeType, originalName: fileVersions.originalName })
    .from(fileVersions)
    .where(and(eq(fileVersions.fileId, fileId), eq(fileVersions.version, file.currentVersion)));
  if (v?.mimeType !== LINK_MIME) throw invalidState("This file is not a web link");
  return uploadNewVersion(db, user, fileId, { filename: v.originalName, body: linkBody(url) });
}
