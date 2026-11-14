import { syncReportSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { recordSyncReport } from "@/server/services/devices";

export const POST = route("device", async ({ req, db, device }) =>
  recordSyncReport(db, device, await body(req, syncReportSchema)),
);
