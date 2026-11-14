import { z } from "zod";
import { route } from "@/server/http";
import { getEvent } from "@/server/services/events";
import { listActivity } from "@/server/services/activity";

export const GET = route<{ id: string }>("user", async ({ db, params }) => {
  const id = z.uuid().parse(params.id);
  await getEvent(db, id);
  return { activity: await listActivity(db, id) };
});
