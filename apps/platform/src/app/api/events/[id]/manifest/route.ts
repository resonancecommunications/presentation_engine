import { z } from "zod";
import { route } from "@/server/http";
import { buildManifest } from "@/server/services/files";
import { assertDeviceAssigned } from "@/server/services/devices";

/** Event manifest for an assigned presentation receiver (device token) or coordinators. */
export const GET = route<{ id: string }>("user_or_device", async ({ db, params, device }) => {
  const id = z.uuid().parse(params.id);
  if (device) await assertDeviceAssigned(db, device.id, id);
  return buildManifest(db, id);
});
