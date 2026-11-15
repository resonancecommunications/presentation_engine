import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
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
 * second PGlite instance on the same directory. A lock file next to the
 * directory stops a second process (another dev server, the seed or migrate
 * script) from opening it at the same time: PGlite is single-process, and two
 * processes writing the same directory corrupt it.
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

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Claims `<dir>.lock` for this process, or throws if a running process holds it. A stale lock (crashed process) is taken over. */
export function lockDataDir(dir: string): void {
  const file = `${dir}.lock`;
  const mine = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
  try {
    writeFileSync(file, mine, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    let other: { pid?: number; startedAt?: string } = {};
    try {
      other = JSON.parse(readFileSync(file, "utf8")) as typeof other;
    } catch {
      /* unreadable: treat as stale */
    }
    if (other.pid && other.pid !== process.pid && alive(other.pid)) {
      throw new Error(
        `The database in ${dir} is already open in another process (pid ${other.pid}, since ${other.startedAt ?? "?"}). ` +
          "Stop that process first (another dev server, or the seed / migrate script): two processes on the same database corrupt it. " +
          `If no such process is running, delete ${file}.`,
      );
    }
    writeFileSync(file, mine);
  }
  process.once("exit", () => {
    try {
      if ((JSON.parse(readFileSync(file, "utf8")) as { pid?: number }).pid === process.pid) unlinkSync(file);
    } catch {
      /* already gone */
    }
  });
}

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
  lockDataDir(dir);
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
