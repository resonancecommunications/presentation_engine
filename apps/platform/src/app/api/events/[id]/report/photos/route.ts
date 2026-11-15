import { z } from "zod";
import { json, route } from "@/server/http";
import { AppError } from "@/server/errors";
import { addReportPhoto, getReport } from "@/server/services/reports";

/** Upload a report photo. Body: raw image bytes. Query: ?day=YYYY-MM-DD (empty for the whole event). */
export const POST = route<{ id: string }>("user", async ({ req, db, params, user }) => {
  const eventId = z.uuid().parse(params.id);
  if (!req.body) throw new AppError(400, "empty_body", "Request body is empty");
  const id = await addReportPhoto(db, user, eventId, new URL(req.url).searchParams.get("day") ?? "", req.body);
  const { photos } = await getReport(db, eventId);
  return json({ photo: photos.find((p) => p.id === id) }, { status: 201 });
});
