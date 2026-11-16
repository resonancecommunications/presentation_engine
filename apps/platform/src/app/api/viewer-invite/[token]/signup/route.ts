import { viewerSignupSchema } from "@resonance/shared";
import { body, clientIp, json, route } from "@/server/http";
import { tooManyRequests } from "@/server/errors";
import { hitRateLimit } from "@/server/auth/rateLimit";
import { createSession, isSecureRequest, sessionCookie } from "@/server/auth/session";
import { signUpViewer } from "@/server/services/members";

/** Someone without an account scans the QR code: creates a viewer account, joins the event and signs in. */
export const POST = route<{ token: string }>("public", async ({ req, db, params }) => {
  if (hitRateLimit(`viewer-signup:${clientIp(req)}`, 10, 15 * 60_000)) throw tooManyRequests("Too many sign-ups from this network. Try again later.");
  const input = await body(req, viewerSignupSchema);
  const { user, event } = await signUpViewer(db, params.token, input);
  const { token, expiresAt } = await createSession(db, user.id, req.headers.get("user-agent"));
  return json({ user, event }, { status: 201, headers: { "set-cookie": sessionCookie(token, expiresAt, isSecureRequest(req)) } });
});
