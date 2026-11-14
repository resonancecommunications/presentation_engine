import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPgliteDb, migrateDb, setDbForTesting, type Db } from "@/db/client";
import { LocalFileStorage, setStorageForTesting } from "@/server/storage/storage";
import { resetRelayForTesting } from "@/server/relay";
import { createUser } from "@/server/services/users";
import { clearAllRateLimits } from "@/server/auth/rateLimit";
import { POST as login } from "@/app/api/auth/login/route";

/** Fresh in-memory PostgreSQL (PGlite) with all migrations applied. */
export async function setupTestDb(): Promise<Db> {
  const db = await createPgliteDb();
  await migrateDb(db, true);
  setDbForTesting(db);
  setStorageForTesting(new LocalFileStorage(mkdtempSync(path.join(tmpdir(), "resonance-test-files-"))));
  clearAllRateLimits();
  resetRelayForTesting();
  return db;
}

type Handler<P> = (req: Request, ctx: { params: Promise<P> }) => Promise<Response>;

export interface CallOptions<P> {
  method?: string;
  body?: unknown;
  /** Raw bytes body (file uploads). */
  raw?: Uint8Array;
  params?: P;
  cookie?: string;
  headers?: Record<string, string>;
  url?: string;
}

/** Invokes a Next.js route handler directly with a standard Request. */
export async function call<P = Record<string, never>>(handler: Handler<P>, opts: CallOptions<P> = {}) {
  const headers: Record<string, string> = { host: "localhost:3000", ...opts.headers };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.raw !== undefined) headers["content-type"] ??= "application/octet-stream";
  if (opts.cookie) headers.cookie = opts.cookie;
  const hasBody = opts.body !== undefined || opts.raw !== undefined;
  const req = new Request(opts.url ?? "http://localhost:3000/api/test", {
    method: opts.method ?? (hasBody ? "POST" : "GET"),
    headers,
    body: opts.raw ? new Blob([new Uint8Array(opts.raw)]) : opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, { params: Promise.resolve((opts.params ?? {}) as P) });
  const bytes = Buffer.from(await res.arrayBuffer());
  const isJson = res.headers.get("content-type")?.includes("application/json");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = isJson && bytes.length ? JSON.parse(bytes.toString("utf8")) : null;
  return { status: res.status, data, headers: res.headers, bytes };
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

/** Minimal valid-looking file contents per type, for upload tests. */
export const SAMPLES = {
  pdf: () => Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"),
  png: () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]),
  mp4: (fill = 2, size = 1024) =>
    Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(size, fill)]),
  pptx: () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200, 3)]),
  exe: () => Buffer.concat([Buffer.from("MZ"), Buffer.alloc(100, 0)]),
};
