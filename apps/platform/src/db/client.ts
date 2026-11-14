import { mkdirSync } from "node:fs";
import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

/**
 * Database access.
 *
 * - DATABASE_URL set  -> node-postgres against a real PostgreSQL server (production).
 * - DATABASE_URL unset -> PGlite: PostgreSQL compiled to WASM, persisted in PGLITE_DIR.
 *   Zero-install for development and tests; same SQL, same migrations.
 *
 * The connection is cached on globalThis so Next.js hot reloads do not open a
 * second PGlite instance on the same directory.
 */

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
/** A database handle or an open transaction; services accept either. */
export type DbOrTx = Parameters<Parameters<Db["transaction"]>[0]>[0] | Db;

export const MIGRATIONS_FOLDER = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "drizzle");

interface DbHolder {
  promise?: Promise<Db>;
  override?: Db;
}
const holder: DbHolder = ((globalThis as Record<string, unknown>).__resonanceDb ??= {}) as DbHolder;

export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  return drizzle(client, { schema }) as unknown as Db;
}

export async function migrateDb(db: Db, isPglite: boolean): Promise<void> {
  if (isPglite) {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
  } else {
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
  }
}

async function connect(): Promise<Db> {
  const autoMigrate = process.env.DB_AUTO_MIGRATE !== "false";
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const db = drizzle(new Pool({ connectionString: url, max: 10 }), { schema }) as unknown as Db;
    if (autoMigrate) await migrateDb(db, false);
    return db;
  }
  const dir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), process.env.PGLITE_DIR ?? "./data/pglite");
  mkdirSync(dir, { recursive: true });
  const db = await createPgliteDb(dir);
  if (autoMigrate) await migrateDb(db, true);
  return db;
}

export function getDb(): Promise<Db> {
  if (holder.override) return Promise.resolve(holder.override);
  holder.promise ??= connect().catch((err) => {
    holder.promise = undefined;
    throw err;
  });
  return holder.promise;
}

/** Tests inject an isolated in-memory database. */
export function setDbForTesting(db: Db | undefined): void {
  holder.override = db;
}
