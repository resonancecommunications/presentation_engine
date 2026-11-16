import { json, route } from "@/server/http";
import { uploadInput } from "@/server/upload";
import { getTransition, removeTransition, transitionPublicView, uploadTransition } from "@/server/services/transitions";

/** The default transition video between program items (Admin → Branding). */
export const GET = route("admin", async ({ db }) => {
  const t = await getTransition(db, null);
  return { transition: t && transitionPublicView(t) };
});

/** Uploads or replaces it. Body: raw video bytes. Query: ?filename=<name> */
export const PUT = route("admin", async ({ req, db, user }) => json({ transition: await uploadTransition(db, user, null, uploadInput(req)) }, { status: 201 }));

export const DELETE = route("admin", async ({ db, user }) => {
  await removeTransition(db, user, null);
});
