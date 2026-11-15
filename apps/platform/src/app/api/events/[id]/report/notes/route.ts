import { z } from "zod";
import { body, route } from "@/server/http";
import { reportNoteSchema, saveReportNote } from "@/server/services/reports";

/** Saves the note for one day ("YYYY-MM-DD") or the whole event (day ""). An empty body clears it. */
export const PUT = route<{ id: string }>("user", async ({ req, db, params, user }) =>
  saveReportNote(db, user, z.uuid().parse(params.id), await body(req, reportNoteSchema)),
);
