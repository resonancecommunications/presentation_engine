import { route } from "@/server/http";

export const GET = route("member", async ({ user }) => ({ user }));
