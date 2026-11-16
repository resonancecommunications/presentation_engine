import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { isStaff } from "@resonance/shared";
import type { Db } from "@/db/client";
import { eventUpdates, events } from "@/db/schema";
import { forbidden, notFound, tooManyRequests } from "@/server/errors";
import { hitRateLimit } from "@/server/auth/rateLimit";
import type { SessionUser } from "@/server/auth/session";
import { assertEventAccess, notifyRecipients } from "./members";
import { pushToUsers } from "./push";

/**
 * Updates posted to everyone on an event (viewers can post too). Staff can
 * mark one important: it shows as a banner. A post notifies the event's
 * people by push (fire-and-forget: posting never waits on delivery).
 */

const columns = {
  id: eventUpdates.id,
  authorId: eventUpdates.authorId,
  authorName: eventUpdates.authorName,
  body: eventUpdates.body,
  important: eventUpdates.important,
  createdAt: eventUpdates.createdAt,
};

export async function listUpdates(db: Db, user: SessionUser, eventId: string, after?: Date) {
  await assertEventAccess(db, user, eventId);
  const filters = [eq(eventUpdates.eventId, eventId), isNull(eventUpdates.deletedAt)];
  if (after) filters.push(gt(eventUpdates.createdAt, after));
  return db.select(columns).from(eventUpdates).where(and(...filters)).orderBy(desc(eventUpdates.createdAt)).limit(200);
}

export async function postUpdate(db: Db, user: SessionUser, eventId: string, input: { body: string; important?: boolean }) {
  await assertEventAccess(db, user, eventId);
  if (input.important && !isStaff(user.role)) throw forbidden("Only administrators and coordinators can mark an update important");
  if (hitRateLimit(`update:${user.id}`, 10, 60_000)) throw tooManyRequests("You are posting too fast. Wait a minute.");
  const [update] = await db
    .insert(eventUpdates)
    .values({ eventId, authorId: user.id, authorName: user.name, body: input.body, important: !!input.important })
    .returning(columns);
  const delivery = (async () => {
    const [e] = await db.select({ title: events.title }).from(events).where(eq(events.id, eventId));
    const recipients = await notifyRecipients(db, eventId, user.id);
    return pushToUsers(db, recipients, {
      title: `${input.important ? "Important · " : ""}${e?.title ?? "Event update"}`,
      body: `${user.name}: ${input.body.length > 180 ? input.body.slice(0, 177) + "…" : input.body}`,
      url: `/events/${eventId}?tab=updates`,
      tag: `event-${eventId}`,
    });
  })().catch((err) => {
    console.error("[push] delivery failed:", (err as Error).message);
    return { sent: 0, removed: 0 };
  });
  return { update: update!, delivery };
}

/** The author, or staff, removes an update. */
export async function deleteUpdate(db: Db, user: SessionUser, eventId: string, updateId: string) {
  await assertEventAccess(db, user, eventId);
  const [u] = await db.select({ authorId: eventUpdates.authorId, eventId: eventUpdates.eventId, deletedAt: eventUpdates.deletedAt }).from(eventUpdates).where(eq(eventUpdates.id, updateId));
  if (!u || u.eventId !== eventId || u.deletedAt) throw notFound("Update");
  if (u.authorId !== user.id && !isStaff(user.role)) throw forbidden("You can only remove your own updates");
  await db.update(eventUpdates).set({ deletedAt: new Date() }).where(eq(eventUpdates.id, updateId));
}
