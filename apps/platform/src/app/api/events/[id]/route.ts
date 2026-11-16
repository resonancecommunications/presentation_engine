import { z } from "zod";
import { eventUpdateSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteEvent, getViewerWorkspace, getWorkspace, updateEvent } from "@/server/services/events";
import { assertEventAccess } from "@/server/services/members";

type P = { id: string };
const id = (p: P) => z.uuid().parse(p.id);

/** Full workspace: event, ordered schedule and computed timing. Viewers get a read-only subset. */
export const GET = route<P>("member", async ({ db, params, user }) => {
  const eventId = id(params);
  await assertEventAccess(db, user, eventId);
  return user.role === "viewer" ? getViewerWorkspace(db, eventId) : getWorkspace(db, eventId);
});

export const PATCH = route<P>("user", async ({ req, db, params, user }) => ({
  event: await updateEvent(db, user, id(params), await body(req, eventUpdateSchema)),
}));

export const DELETE = route<P>("user", async ({ db, params }) => {
  await deleteEvent(db, id(params));
});
