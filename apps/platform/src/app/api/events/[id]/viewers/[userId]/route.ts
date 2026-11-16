import { z } from "zod";
import { route } from "@/server/http";
import { removeViewer } from "@/server/services/members";

/** Removes a viewer from the event (their account stays; other events are unaffected). */
export const DELETE = route<{ id: string; userId: string }>("admin", async ({ db, params, user }) => {
  await removeViewer(db, z.uuid().parse(params.id), z.uuid().parse(params.userId), user.id);
});
