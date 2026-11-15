import { z } from "zod";
import { body, route } from "@/server/http";
import { deleteReportPhoto, getReportPhotoContent, reportPhotoPatchSchema, updateReportPhoto } from "@/server/services/reports";

type P = { id: string; photoId: string };
const ids = (p: P) => [z.uuid().parse(p.id), z.uuid().parse(p.photoId)] as const;

/** The image itself, shown inline in the report (sandboxed, never run as a page). */
export const GET = route<P>("user", async ({ db, params }) => {
  const [eventId, photoId] = ids(params);
  const { photo, stream } = await getReportPhotoContent(db, eventId, photoId);
  return new Response(stream, {
    headers: {
      "content-type": photo.mimeType,
      "content-length": String(photo.sizeBytes),
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
    },
  });
});

export const PATCH = route<P>("user", async ({ req, db, params, user }) => {
  const [eventId, photoId] = ids(params);
  await updateReportPhoto(db, user, eventId, photoId, await body(req, reportPhotoPatchSchema));
  return { ok: true };
});

export const DELETE = route<P>("user", async ({ db, params, user }) => {
  const [eventId, photoId] = ids(params);
  await deleteReportPhoto(db, user, eventId, photoId);
  return { ok: true };
});
