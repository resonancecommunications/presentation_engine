import { route } from "@/server/http";
import { pushPublicKey } from "@/server/services/push";

/** The VAPID public key browsers subscribe with (null when push is not set up). */
export const GET = route("member", async () => ({ publicKey: pushPublicKey() }));
