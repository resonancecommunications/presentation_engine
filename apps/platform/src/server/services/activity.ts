import { desc, eq } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { eventActivity, users } from "@/db/schema";

export async function logActivity(
  db: DbOrTx,
  eventId: string,
  userId: string | null,
  action: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await db.insert(eventActivity).values({ eventId, userId, action, details: details ?? null });
}

export async function listActivity(db: Db, eventId: string, limit = 200) {
  return db
    .select({
      id: eventActivity.id,
      action: eventActivity.action,
      details: eventActivity.details,
      createdAt: eventActivity.createdAt,
      userName: users.name,
    })
    .from(eventActivity)
    .leftJoin(users, eq(users.id, eventActivity.userId))
    .where(eq(eventActivity.eventId, eventId))
    .orderBy(desc(eventActivity.createdAt))
    .limit(limit);
}
