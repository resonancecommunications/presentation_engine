import { json, route } from "@/server/http";
import { clearSessionCookie, deleteSession, readCookie, SESSION_COOKIE } from "@/server/auth/session";

export const POST = route("public", async ({ req, db }) => {
  const token = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
  if (token) await deleteSession(db, token);
  return json({ ok: true }, { headers: { "set-cookie": clearSessionCookie() } });
});
