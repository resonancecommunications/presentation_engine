import { z } from "zod";
import { AppError } from "./errors";

/**
 * Uploads are raw request bodies (not multipart): the browser streams the File
 * directly and the server writes it to disk while hashing, so multi-gigabyte
 * videos never sit in memory. The filename travels in the query string.
 */
export function uploadInput(req: Request) {
  const filename = z
    .string()
    .min(1, "filename query parameter is required")
    .max(1000)
    .parse(new URL(req.url).searchParams.get("filename") ?? "");
  if (!req.body) throw new AppError(400, "empty_body", "Request body is empty");
  return { filename, body: req.body };
}
