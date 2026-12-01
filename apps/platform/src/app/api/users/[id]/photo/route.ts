import { z } from "zod";
import { AppError } from "@/server/errors";
import { route } from "@/server/http";
import { getUserPhoto, removeUserPhoto, setUserPhoto } from "@/server/services/users";

type P = { id: string };

/** A user's photo (avatars). The URL carries ?v=<updated>, so it is cached for good. */
export const GET = route<P>("member", async ({ db, params }) => {
  const { mime, stream } = await getUserPhoto(db, z.uuid().parse(params.id));
  return new Response(stream, {
    headers: {
      "content-type": mime,
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
    },
  });
});

/** Administrators set a user's photo: the image bytes as the body (JPEG, PNG or WebP). */
export const PUT = route<P>("admin", async ({ req, db, params }) => {
  if (!req.body) throw new AppError(400, "empty_body", "Request body is empty");
  return { user: await setUserPhoto(db, z.uuid().parse(params.id), req.body) };
});

export const DELETE = route<P>("admin", async ({ db, params }) => ({ user: await removeUserPhoto(db, z.uuid().parse(params.id)) }));
