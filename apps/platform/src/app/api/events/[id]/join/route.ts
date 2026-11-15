import { z } from "zod";
import { body, route } from "@/server/http";
import { closeJoining, getJoinStatus, openJoining } from "@/server/services/join";

/**
 * Joining from the desktop app. Everyone in the workspace sees whether it is
 * open; only administrators see the PIN and open, renew or close it.
 */
export const GET = route<{ id: string }>("user", async ({ db, params, user }) => ({
  join: await getJoinStatus(db, z.uuid().parse(params.id), user.role === "admin"),
}));

export const POST = route<{ id: string }>("admin", async ({ req, db, params, user }) => {
  const { renew } = req.headers.get("content-type")?.includes("json") ? await body(req, z.object({ renew: z.boolean().optional() })) : { renew: false };
  return { join: await openJoining(db, z.uuid().parse(params.id), user.id, renew ?? false) };
});

export const DELETE = route<{ id: string }>("admin", async ({ db, params, user }) => ({
  join: await closeJoining(db, z.uuid().parse(params.id), user.id),
}));
