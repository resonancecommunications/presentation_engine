import { ZodError, type ZodType } from "zod";
import { getDb, type Db } from "@/db/client";
import { AppError, forbidden, unauthorized } from "./errors";
import { getSessionUser, readCookie, SESSION_COOKIE, type SessionUser } from "./auth/session";

/**
 * Wrapper for Next.js route handlers.
 * - resolves the DB and the session user
 * - enforces auth level ("public" | "user" | "admin")
 * - rejects cross-origin state-changing requests (CSRF defence on top of SameSite cookies)
 * - maps AppError / ZodError to JSON error responses
 *
 * Handlers only use the standard Request API so they can be unit tested
 * without a running Next.js server.
 */

type Auth = "public" | "user" | "admin";

export interface RouteContext<P> {
  req: Request;
  db: Db;
  params: P;
  user: SessionUser | null;
}

export interface AuthedContext<P> extends RouteContext<P> {
  user: SessionUser;
}

type NextCtx<P> = { params: Promise<P> };

export function route<P = Record<string, never>>(
  auth: "user" | "admin",
  fn: (ctx: AuthedContext<P>) => Promise<Response | unknown>,
): (req: Request, ctx: NextCtx<P>) => Promise<Response>;
export function route<P = Record<string, never>>(
  auth: "public",
  fn: (ctx: RouteContext<P>) => Promise<Response | unknown>,
): (req: Request, ctx: NextCtx<P>) => Promise<Response>;
export function route<P>(auth: Auth, fn: (ctx: AuthedContext<P>) => Promise<Response | unknown>) {
  return async (req: Request, ctx: NextCtx<P>): Promise<Response> => {
    try {
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) assertSameOrigin(req);
      const db = await getDb();
      const token = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
      const user = await getSessionUser(db, token);
      if (auth !== "public" && !user) throw unauthorized();
      if (auth === "admin" && user?.role !== "admin") throw forbidden();
      const params = ((await ctx?.params) ?? {}) as P;
      // For "public" routes user may be null; the overloads type that correctly.
      const result = await fn({ req, db, params, user } as AuthedContext<P>);
      if (result instanceof Response) return result;
      if (result === undefined) return new Response(null, { status: 204 });
      return json(result);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) {
    return json({ error: { code: err.code, message: err.message, details: err.details } }, { status: err.status });
  }
  if (err instanceof ZodError) {
    return json(
      {
        error: {
          code: "validation_error",
          message: err.issues[0]?.message ?? "Invalid input",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  console.error("[api] unhandled error", err);
  return json({ error: { code: "internal_error", message: "Internal server error" } }, { status: 500 });
}

/** Parses and validates a JSON body. Requires a JSON content type. */
export async function body<T extends ZodType>(req: Request, schema: T) {
  const type = req.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) {
    throw new AppError(415, "unsupported_media_type", "Expected application/json");
  }
  let data: unknown;
  try {
    data = await req.json();
  } catch {
    throw new AppError(400, "invalid_json", "Malformed JSON body");
  }
  return schema.parse(data) as T["_output"];
}

export function query<T extends ZodType>(req: Request, schema: T) {
  return schema.parse(Object.fromEntries(new URL(req.url).searchParams)) as T["_output"];
}

function assertSameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return; // non-browser clients (receiver, scripts) send no Origin
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw forbidden("Invalid origin");
  }
  if (!host || originHost !== host) throw forbidden("Cross-origin request rejected");
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}
