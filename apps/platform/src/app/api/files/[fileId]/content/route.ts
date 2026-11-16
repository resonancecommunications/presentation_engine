import { z } from "zod";
import { route } from "@/server/http";
import { serveStored } from "@/server/storage/serve";
import { getVersionForDownload } from "@/server/services/files";
import { assertDeviceAssigned } from "@/server/services/devices";

/** Streams a file version (byte ranges, ETag = SHA-256; see serveStored). */
export const GET = route<{ fileId: string }>("user_or_device", async ({ req, db, params, device }) => {
  const url = new URL(req.url);
  const versionParam = url.searchParams.get("version");
  const version = versionParam ? z.coerce.number().int().min(1).parse(versionParam) : undefined;
  const { file, version: v } = await getVersionForDownload(db, z.uuid().parse(params.fileId), version);
  if (device) await assertDeviceAssigned(db, device.id, file.eventId);
  return serveStored(req, v, { "x-file-version": String(v.version) });
});
