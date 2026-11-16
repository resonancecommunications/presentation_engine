import { z } from "zod";
import { pushSubscriptionSchema } from "@resonance/shared";
import { body, route } from "@/server/http";
import { deleteSubscription, saveSubscription } from "@/server/services/push";

/** This browser's push subscription (notifications on this device). */
export const POST = route("member", async ({ req, db, user }) => {
  await saveSubscription(db, user.id, await body(req, pushSubscriptionSchema), req.headers.get("user-agent"));
  return { subscribed: true };
});

export const DELETE = route("member", async ({ req, db, user }) => {
  await deleteSubscription(db, user.id, (await body(req, z.object({ endpoint: z.url().max(1000) }))).endpoint);
  return { subscribed: false };
});
