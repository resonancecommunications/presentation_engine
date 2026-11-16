import { passwordChangeSchema } from "@resonance/shared";
import { body, json, route } from "@/server/http";
import { createSession, deleteUserSessions, isSecureRequest, sessionCookie } from "@/server/auth/session";
import { changePassword } from "@/server/services/users";

/** Changes the caller's password and signs out every other session. */
export const POST = route("member", async ({ req, db, user }) => {
  const input = await body(req, passwordChangeSchema);
  await changePassword(db, user.id, input.currentPassword, input.newPassword);
  await deleteUserSessions(db, user.id);
  const { token, expiresAt } = await createSession(db, user.id, req.headers.get("user-agent"));
  return json({ ok: true }, { headers: { "set-cookie": sessionCookie(token, expiresAt, isSecureRequest(req)) } });
});
