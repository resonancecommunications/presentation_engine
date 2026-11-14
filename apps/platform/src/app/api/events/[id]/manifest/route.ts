import { z } from "zod";
import { route } from "@/server/http";
import { buildManifest } from "@/server/services/files";

/** Event manifest for the presentation receiver (device token) or coordinators. */
export const GET = route<{ id: string }>("user_or_device", async ({ db, params }) =>
  buildManifest(db, z.uuid().parse(params.id)),
);
