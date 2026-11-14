/** Applies pending SQL migrations to DATABASE_URL (or the local PGlite database). */
process.env.DB_AUTO_MIGRATE = "false";
const { getDb, migrateDb } = await import("../src/db/client");
const db = await getDb();
await migrateDb(db, !process.env.DATABASE_URL);
console.log("Migrations applied.");
process.exit(0);
export {};
