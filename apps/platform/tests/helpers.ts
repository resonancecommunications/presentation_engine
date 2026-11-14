import { createPgliteDb, migrateDb, setDbForTesting, type Db } from "@/db/client";
import { createUser } from "@/server/services/users";
import { clearAllRateLimits } from "@/server/auth/rateLimit";
import { POST as login } from "@/app/api/auth/login/route";

/** Fresh in-memory PostgreSQL (PGlite) with all migrations applied. */
export async function setupTestDb(): Promise<Db> {
  const db = await createPgliteDb();
  await migrateDb(db, true);
  setDbForTesting(db);
  clearAllRateLimits();
  return db;
}

type Handler<P> = (req: Request, ctx: { params: Promise<P> }) => Promise<Response>;

export interface CallOptions<P> {
  method?: string;
  body?: unknown;
  params?: P;
  cookie?: string;
  headers?: Record<string, string>;
  url?: string;
}

/** Invokes a Next.js route handler directly with a standard Request. */
export async function call<P = Record<string, never>>(handler: Handler<P>, opts: CallOptions<P> = {}) {
  const headers: Record<string, string> = { host: "localhost:3000", ...opts.headers };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.cookie) headers.cookie = opts.cookie;
  const req = new Request(opts.url ?? "http://localhost:3000/api/test", {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, { params: Promise.resolve((opts.params ?? {}) as P) });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = text ? JSON.parse(text) : null;
  return { status: res.status, data, headers: res.headers };
}

export async function createUserAndLogin(
  db: Db,
  role: "admin" | "coordinator" = "coordinator",
  email = `${role}-${Math.random().toString(36).slice(2)}@test.local`,
) {
  const password = "correct-horse-battery";
  const user = await createUser(db, { email, name: `${role} user`, password, role });
  const res = await call(login, { body: { email, password } });
  const setCookie = res.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0]!;
  return { user, cookie, password };
}
