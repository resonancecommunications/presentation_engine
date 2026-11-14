/**
 * Creates the initial administrator from ADMIN_EMAIL / ADMIN_NAME / ADMIN_PASSWORD.
 * Idempotent: does nothing if the email already exists.
 */
import { userCreateSchema } from "@resonance/shared";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db/client";
import { users } from "../src/db/schema";
import { createUser } from "../src/server/services/users";

const input = userCreateSchema.parse({
  email: process.env.ADMIN_EMAIL,
  name: process.env.ADMIN_NAME ?? "Administrator",
  password: process.env.ADMIN_PASSWORD,
  role: "admin",
});
const db = await getDb();
const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email));
if (existing) {
  console.log(`Admin ${input.email} already exists.`);
} else {
  await createUser(db, input);
  console.log(`Created admin ${input.email}.`);
}
process.exit(0);
