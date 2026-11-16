import { z } from "zod";
import { updatePostSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { listUpdates, postUpdate } from "@/server/services/updates";

type P = { id: string };

/** Updates for everyone on the event; `?after=<ISO time>` returns only newer ones. */
export const GET = route<P>("member", async ({ req, db, params, user }) => {
  const after = new URL(req.url).searchParams.get("after");
  const since = after ? z.iso.datetime({ offset: true }).parse(after) : null;
  return { updates: await listUpdates(db, user, z.uuid().parse(params.id), since ? new Date(since) : undefined), serverTime: new Date().toISOString() };
});

/** Anyone on the event posts (viewers included); only staff mark one important. */
export const POST = route<P>("member", async ({ req, db, params, user }) => {
  const { update } = await postUpdate(db, user, z.uuid().parse(params.id), await body(req, updatePostSchema));
  return json({ update }, { status: 201 });
});
