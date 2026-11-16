import { z } from "zod";
import { TRANSITION_MODES } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { uploadInput } from "@/server/upload";
import { getEventTransitionInfo, removeTransition, setTransitionMode, uploadTransition } from "@/server/services/transitions";

type P = { id: string };
const id = (p: P) => z.uuid().parse(p.id);

/** The event's transition between items: mode, its own video and the default. */
export const GET = route<P>("user", async ({ db, params }) => ({ transition: await getEventTransitionInfo(db, id(params)) }));

/** Choose the default, the event's own video (administrators) or none. */
export const PATCH = route<P>("user", async ({ req, db, params, user }) => ({
  transition: await setTransitionMode(db, user, id(params), (await body(req, z.object({ mode: z.enum(TRANSITION_MODES) }))).mode),
}));

/** Administrators upload the event's own video (and switch the event to it). Body: raw bytes, ?filename= */
export const PUT = route<P>("admin", async ({ req, db, params, user }) => {
  await uploadTransition(db, user, id(params), uploadInput(req));
  return json({ transition: await getEventTransitionInfo(db, id(params)) }, { status: 201 });
});

export const DELETE = route<P>("admin", async ({ db, params, user }) => {
  await removeTransition(db, user, id(params));
  return { transition: await getEventTransitionInfo(db, id(params)) };
});
