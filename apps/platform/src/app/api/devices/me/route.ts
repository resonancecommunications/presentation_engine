import { route } from "@/server/http";

/** Lets a receiver confirm its token and connectivity. */
export const GET = route("device", async ({ device }) => ({ device, serverTime: new Date().toISOString() }));
