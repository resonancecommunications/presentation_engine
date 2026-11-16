import { route } from "@/server/http";
import { acceptInvite } from "@/server/services/members";

/** A signed-in person joins the event from the QR code (viewers get access; staff get its updates). */
export const POST = route<{ token: string }>("member", async ({ db, params, user }) => ({
  event: await acceptInvite(db, user, params.token),
}));
