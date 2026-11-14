import { asc, eq } from "drizzle-orm";
import type { UserCreateInput } from "@resonance/shared";
import type { Db } from "@/db/client";
import { users } from "@/db/schema";
import { AppError, conflict } from "@/server/errors";
import { getDummyHash, hashPassword, verifyPassword } from "@/server/auth/password";
import type { SessionUser } from "@/server/auth/session";

const publicColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  isActive: users.isActive,
  createdAt: users.createdAt,
};

export async function listUsers(db: Db) {
  return db.select(publicColumns).from(users).orderBy(asc(users.name));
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
    .returning(publicColumns);
  return user!;
}

export async function setUserActive(db: Db, id: string, isActive: boolean) {
  const [user] = await db
    .update(users)
    .set({ isActive, updatedAt: new Date() })
    .where(eq(users.id, id))
    .returning(publicColumns);
  return user ?? null;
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
