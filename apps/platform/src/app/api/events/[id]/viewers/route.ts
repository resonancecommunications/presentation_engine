import { z } from "zod";
import { route } from "@/server/http";
import { listViewers } from "@/server/services/members";
import { getEvent } from "@/server/services/events";

/** Viewers of the event (administrators). */
export const GET = route<{ id: string }>("admin", async ({ db, params }) => {
  const eventId = z.uuid().parse(params.id);
  await getEvent(db, eventId);
  return { viewers: await listViewers(db, eventId) };
});
