import { z } from "zod";
import { eventDevicesSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { getEvent } from "@/server/services/events";
import { addEventDevices, listEventDevices, setEventDevices } from "@/server/services/devices";

type P = { id: string };

export const GET = route<P>("user", async ({ db, params }) => {
  const id = z.uuid().parse(params.id);
  await getEvent(db, id);
  return { devices: await listEventDevices(db, id) };
});

/** Replace the set of presentation computers assigned to the event. */
export const PUT = route<P>("user", async ({ req, db, params, user }) => {
  const { deviceIds } = await body(req, eventDevicesSchema);
  return { devices: await setEventDevices(db, user, z.uuid().parse(params.id), deviceIds) };
});

/** Add presentation computers to the event (they sync its files right away). */
export const POST = route<P>("user", async ({ req, db, params, user }) => {
  const { deviceIds } = await body(req, eventDevicesSchema);
  return { devices: await addEventDevices(db, user, z.uuid().parse(params.id), deviceIds) };
});
