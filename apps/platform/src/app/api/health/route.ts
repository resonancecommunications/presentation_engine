import { sql } from "drizzle-orm";
import { route } from "@/server/http";

export const GET = route("public", async ({ db }) => {
  await db.execute(sql`select 1`);
  return { ok: true, time: new Date().toISOString() };
});
