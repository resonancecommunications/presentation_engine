import { route } from "@/server/http";
import { getUser } from "@/server/services/users";

/** The signed-in user, with their photo for the sidebar. */
export const GET = route("member", async ({ db, user }) => {
  const { photoUrl } = await getUser(db, user.id).catch(() => ({ photoUrl: null }));
  return { user: { ...user, photoUrl } };
});
