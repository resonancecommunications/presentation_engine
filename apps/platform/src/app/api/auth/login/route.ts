import { loginSchema } from "@resonance/shared";
import { body, clientIp, json, route } from "@/server/http";
import { AppError, tooManyRequests } from "@/server/errors";
import { hitRateLimit, resetRateLimit } from "@/server/auth/rateLimit";
import { createSession, isSecureRequest, sessionCookie } from "@/server/auth/session";
import { authenticate } from "@/server/services/users";

const WINDOW_MS = 15 * 60 * 1000;

export const POST = route("public", async ({ req, db }) => {
  const input = await body(req, loginSchema);
  const key = `${clientIp(req)}:${input.email}`;
  if (hitRateLimit(key, 10, WINDOW_MS)) {
    throw tooManyRequests("Too many login attempts. Try again in a few minutes.");
  }
  const user = await authenticate(db, input.email, input.password);
  if (!user) throw new AppError(401, "invalid_credentials", "Incorrect email or password");
  resetRateLimit(key);
  const { token, expiresAt } = await createSession(db, user.id, req.headers.get("user-agent"));
  return json({ user }, { headers: { "set-cookie": sessionCookie(token, expiresAt, isSecureRequest(req)) } });
});
