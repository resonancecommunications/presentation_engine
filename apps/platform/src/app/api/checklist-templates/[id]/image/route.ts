import { z } from "zod";
import { checklistArtSchema } from "@resonance/shared";
import { AppError } from "@/server/errors";
import { body, route } from "@/server/http";
import { getChecklistTemplateImage, setChecklistTemplateArt, setChecklistTemplateImage } from "@/server/services/checklistTemplates";

type P = { id: string };
const id = (p: P) => z.uuid().parse(p.id);

/** The template's uploaded image. The URL carries ?v=<updated>, so it is cached for good. */
export const GET = route<P>("user", async ({ db, params }) => {
  const { mime, stream } = await getChecklistTemplateImage(db, id(params));
  return new Response(stream, {
    headers: {
      "content-type": mime,
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
    },
  });
});

/**
 * Changes the picture: a JSON body `{ art }` picks a built-in illustration
 * (null: from the name); an image body (JPEG, PNG or WebP) uploads its own.
 */
export const PUT = route<P>("user", async ({ req, db, params }) => {
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    const { art } = await body(req, checklistArtSchema);
    return { template: await setChecklistTemplateArt(db, id(params), art) };
  }
  if (!req.body) throw new AppError(400, "empty_body", "Request body is empty");
  return { template: await setChecklistTemplateImage(db, id(params), req.body) };
});
