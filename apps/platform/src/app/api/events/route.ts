import { eventCreateSchema, eventListQuerySchema } from "@resonance/shared";
import { body, json, query, route } from "@/server/http";
import { createEvent, listEvents } from "@/server/services/events";

export const GET = route("user", async ({ req, db }) => ({
  events: await listEvents(db, query(req, eventListQuerySchema)),
}));

export const POST = route("user", async ({ req, db, user }) => {
  const event = await createEvent(db, user, await body(req, eventCreateSchema));
  return json({ event }, { status: 201 });
});
