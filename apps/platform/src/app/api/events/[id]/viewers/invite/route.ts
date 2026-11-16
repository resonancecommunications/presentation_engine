import { z } from "zod";
import { body, route } from "@/server/http";
import { closeViewerInvite, getViewerInvite, openViewerInvite } from "@/server/services/members";

type P = { id: string };
const id = (p: P) => z.uuid().parse(p.id);

/** The viewer invite (QR code secret): administrators only. */
export const GET = route<P>("admin", async ({ db, params }) => ({ invite: await getViewerInvite(db, id(params)) }));

/** Opens the invite, or makes a new code with { renew: true } (the old QR code stops working). */
export const POST = route<P>("admin", async ({ req, db, params, user }) => {
  const { renew } = req.headers.get("content-type")?.includes("json") ? await body(req, z.object({ renew: z.boolean().optional() })) : { renew: false };
  return { invite: await openViewerInvite(db, id(params), user.id, renew ?? false) };
});

export const DELETE = route<P>("admin", async ({ db, params, user }) => ({ invite: await closeViewerInvite(db, id(params), user.id) }));
