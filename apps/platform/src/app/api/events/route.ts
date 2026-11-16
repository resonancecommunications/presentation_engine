import { eventCreateSchema, eventListQuerySchema } from "@resonance/shared";
import { body, json, query, route } from "@/server/http";
import { createEvent, listEvents } from "@/server/services/events";

/** Staff: every event. Viewers: the events they joined. */
export const GET = route("member", async ({ req, db, user }) => ({
  events: await listEvents(db, query(req, eventListQuerySchema), user),
}));

export const POST = route("user", async ({ req, db, user }) => {
  const event = await createEvent(db, user, await body(req, eventCreateSchema));
  return json({ event }, { status: 201 });
});
