import { z } from "zod";
import { body, route } from "@/server/http";
import { assertEventAccess, getNotify, setNotify } from "@/server/services/members";

type P = { id: string };

/** Whether I get notifications for this event's updates. */
export const GET = route<P>("member", async ({ db, params, user }) => {
  const eventId = z.uuid().parse(params.id);
  await assertEventAccess(db, user, eventId);
  return { notify: await getNotify(db, user, eventId) };
});

export const PUT = route<P>("member", async ({ req, db, params, user }) => ({
  notify: await setNotify(db, user, z.uuid().parse(params.id), (await body(req, z.object({ notify: z.boolean() }))).notify),
}));
