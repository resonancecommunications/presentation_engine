import { deviceCreateSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { createDevice, listDevices } from "@/server/services/devices";

export const GET = route("user", async ({ db }) => ({ devices: await listDevices(db) }));

/** Registers a presentation computer. The token is returned once and never stored in plain text. */
export const POST = route("admin", async ({ req, db, user }) => {
  const { name } = await body(req, deviceCreateSchema);
  return json(await createDevice(db, user, name), { status: 201 });
});
