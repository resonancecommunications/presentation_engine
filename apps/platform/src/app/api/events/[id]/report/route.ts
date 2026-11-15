import { z } from "zod";
import { route } from "@/server/http";
import { getReport } from "@/server/services/reports";

/** The coordinator's report notes and photos (timings come from the workspace). */
export const GET = route<{ id: string }>("user", async ({ db, params }) => getReport(db, z.uuid().parse(params.id)));
