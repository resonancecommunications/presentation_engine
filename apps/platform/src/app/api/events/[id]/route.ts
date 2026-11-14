import { z } from "zod";
import { eventUpdateSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteEvent, getWorkspace, updateEvent } from "@/server/services/events";

type P = { id: string };
const id = (p: P) => z.uuid().parse(p.id);

/** Full workspace: event, ordered schedule and computed timing. */
export const GET = route<P>("user", async ({ db, params }) => getWorkspace(db, id(params)));

export const PATCH = route<P>("user", async ({ req, db, params, user }) => ({
  event: await updateEvent(db, user, id(params), await body(req, eventUpdateSchema)),
}));

export const DELETE = route<P>("user", async ({ db, params }) => {
  await deleteEvent(db, id(params));
});
