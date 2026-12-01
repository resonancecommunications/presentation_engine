import { and, asc, eq, ne } from "drizzle-orm";
import type { UserCreateInput, UserUpdateInput } from "@resonance/shared";
import type { Db } from "@/db/client";
import { users } from "@/db/schema";
import { AppError, conflict, invalidState, notFound } from "@/server/errors";
import { getStorage } from "@/server/storage/storage";
import { PHOTO_TYPES } from "./reports";
import { deleteUserSessions } from "@/server/auth/session";
import { getDummyHash, hashPassword, verifyPassword } from "@/server/auth/password";
import type { SessionUser } from "@/server/auth/session";

const columns = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  isActive: users.isActive,
  createdAt: users.createdAt,
  photoUpdatedAt: users.photoUpdatedAt,
};

/** The URL of a user's photo (changes when it's replaced, so it can be cached for good), or null. */
export const photoUrl = (u: { id: string; photoUpdatedAt: Date | null }) => (u.photoUpdatedAt ? `/api/users/${u.id}/photo?v=${u.photoUpdatedAt.getTime()}` : null);

const toPublic = ({ photoUpdatedAt, ...u }: { id: string; email: string; name: string; role: (typeof users.$inferSelect)["role"]; isActive: boolean; createdAt: Date; photoUpdatedAt: Date | null }) => ({
  ...u,
  photoUrl: photoUrl({ id: u.id, photoUpdatedAt }),
});

export async function listUsers(db: Db) {
  return (await db.select(columns).from(users).orderBy(asc(users.name))).map(toPublic);
}

export async function getUser(db: Db, id: string) {
  const [u] = await db.select(columns).from(users).where(eq(users.id, id));
  if (!u) throw notFound("User");
  return toPublic(u);
}

/** Refuses a change that would leave no active administrator. */
async function assertAnotherActiveAdmin(db: Db, id: string, what: string) {
  const [other] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.isActive, true), ne(users.id, id)))
    .limit(1);
  if (!other) throw invalidState(`You can't ${what} the last active administrator`);
}

export async function createUser(db: Db, raw: UserCreateInput) {
  const input = { ...raw, email: raw.email.trim().toLowerCase() };
  const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email));
  if (existing.length > 0) throw conflict("A user with this email already exists");
  const [user] = await db
    .insert(users)
    .values({
      email: input.email,
      name: input.name,
      role: input.role,
      passwordHash: await hashPassword(input.password),
    })
    .returning(columns);
  return toPublic(user!);
}

/** Administrators edit a user's name, role and activation (not their own role or activation). The email can't change. */
export async function updateUser(db: Db, actorId: string, id: string, raw: UserUpdateInput) {
  const current = await getUser(db, id);
  const input = raw;
  if (id === actorId && input.isActive === false) throw invalidState("You cannot deactivate your own account");
  if (id === actorId && input.role && input.role !== current.role) throw invalidState("You cannot change your own role");
  const losesAdmin = current.role === "admin" && current.isActive && (input.isActive === false || (input.role && input.role !== "admin"));
  if (losesAdmin) await assertAnotherActiveAdmin(db, id, input.isActive === false ? "deactivate" : "change the role of");
  const [user] = await db
    .update(users)
    .set({
      ...(input.name ? { name: input.name } : {}),
      ...(input.role ? { role: input.role } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      updatedAt: new Date(),
    })
    .where(eq(users.id, id))
    .returning(columns);
  // Deactivated or demoted: sign them out everywhere, so the new rights apply at once.
  if (input.isActive === false || (input.role && input.role !== current.role)) await deleteUserSessions(db, id);
  return toPublic(user!);
}

export async function setUserActive(db: Db, id: string, isActive: boolean) {
  const [user] = await db.update(users).set({ isActive, updatedAt: new Date() }).where(eq(users.id, id)).returning(columns);
  return user ? toPublic(user) : null;
}

/**
 * Deletes a user. Their sessions, push subscriptions and event memberships go
 * with them; history they made (activity, ticks, uploads, updates) stays,
 * without their name; events they coordinate are left without a coordinator.
 */
export async function deleteUser(db: Db, actorId: string, id: string) {
  if (id === actorId) throw invalidState("You cannot delete your own account");
  const current = await getUser(db, id);
  if (current.role === "admin" && current.isActive) await assertAnotherActiveAdmin(db, id, "delete");
  const [row] = await db.select({ photoKey: users.photoKey }).from(users).where(eq(users.id, id));
  await db.delete(users).where(eq(users.id, id));
  if (row?.photoKey) await getStorage().delete(row.photoKey).catch(() => {});
}

export const MAX_USER_PHOTO_BYTES = 2 * 1024 * 1024;

/** Replaces a user's photo (JPEG, PNG or WebP; the browser sends it resized). */
export async function setUserPhoto(db: Db, id: string, body: ReadableStream<Uint8Array>) {
  const [row] = await db.select({ photoKey: users.photoKey }).from(users).where(eq(users.id, id));
  if (!row) throw notFound("User");
  const storage = getStorage();
  const ingested = await storage.ingest(body, MAX_USER_PHOTO_BYTES);
  const type = PHOTO_TYPES.find((t) => t.test(ingested.head));
  if (!type) {
    await storage.discard(ingested.tempId);
    throw new AppError(415, "unsupported_photo", "Photos must be JPEG, PNG or WebP images");
  }
  const key = `users/${id}/${crypto.randomUUID()}`;
  try {
    await storage.commit(ingested.tempId, key);
    await db.update(users).set({ photoKey: key, photoMime: type.mime, photoUpdatedAt: new Date() }).where(eq(users.id, id));
  } catch (err) {
    await storage.discard(ingested.tempId).catch(() => {});
    throw err;
  }
  if (row.photoKey) await storage.delete(row.photoKey).catch(() => {});
  return getUser(db, id);
}

export async function removeUserPhoto(db: Db, id: string) {
  const [row] = await db.select({ photoKey: users.photoKey }).from(users).where(eq(users.id, id));
  if (!row) throw notFound("User");
  await db.update(users).set({ photoKey: null, photoMime: null, photoUpdatedAt: null }).where(eq(users.id, id));
  if (row.photoKey) await getStorage().delete(row.photoKey).catch(() => {});
  return getUser(db, id);
}

export async function getUserPhoto(db: Db, id: string) {
  const [row] = await db.select({ photoKey: users.photoKey, photoMime: users.photoMime }).from(users).where(eq(users.id, id));
  if (!row?.photoKey || !row.photoMime) throw notFound("Photo");
  return { mime: row.photoMime, stream: getStorage().read(row.photoKey) };
}

/** Returns the user on valid credentials, null otherwise. Constant-ish time for unknown emails. */
export async function authenticate(db: Db, email: string, password: string): Promise<SessionUser | null> {
  const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
  if (!user) {
    await verifyPassword(password, await getDummyHash());
    return null;
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok || !user.isActive) return null;
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

/**
 * Administrators set a user's password (Users page). The user is signed out
 * everywhere, so the old password stops working at once (your own session stays).
 */
export async function setUserPassword(db: Db, actorId: string, id: string, password: string) {
  await getUser(db, id);
  await db.update(users).set({ passwordHash: await hashPassword(password), updatedAt: new Date() }).where(eq(users.id, id));
  if (id !== actorId) await deleteUserSessions(db, id);
}

export async function changePassword(db: Db, userId: string, currentPassword: string, newPassword: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
    throw new AppError(400, "invalid_credentials", "Current password is incorrect");
  }
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(newPassword), updatedAt: new Date() })
    .where(eq(users.id, userId));
}
