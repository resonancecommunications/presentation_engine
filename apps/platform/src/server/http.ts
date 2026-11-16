import { ZodError, type ZodType } from "zod";
import { getDb, type Db } from "@/db/client";
import { AppError, forbidden, unauthorized } from "./errors";
import { getSessionUser, readCookie, SESSION_COOKIE, type SessionUser } from "./auth/session";
import { authenticateDevice, type DeviceInfo } from "./services/devices";

/**
 * Wrapper for Next.js route handlers.
 * - resolves the DB, the session user and/or the registered device
 * - enforces the auth level:
 *     "public" | "user" | "admin"          human sessions (cookie); "user" = staff
 *                                          (administrators and coordinators): viewers are refused
 *     "member"                             any signed-in person, viewers included; the
 *                                          handler checks the event (assertEventAccess)
 *     "device"                             presentation receiver (Bearer rdev_… token)
 *     "user_or_device"                     either
 * - rejects cross-origin state-changing requests (CSRF defence on top of SameSite cookies)
 * - maps AppError / ZodError to JSON error responses
 *
 * Handlers only use the standard Request API so they can be unit tested
 * without a running Next.js server.
 */

type Auth = "public" | "user" | "member" | "admin" | "device" | "user_or_device";

export interface RouteContext<P> {
  req: Request;
  db: Db;
  params: P;
  user: SessionUser | null;
  device: DeviceInfo | null;
}

export interface AuthedContext<P> extends RouteContext<P> {
  user: SessionUser;
}

export interface DeviceContext<P> extends RouteContext<P> {
  device: DeviceInfo;
}

type NextCtx<P> = { params: Promise<P> };
type Handler<P> = (req: Request, ctx: NextCtx<P>) => Promise<Response>;

export function route<P = Record<string, never>>(
  auth: "user" | "member" | "admin",
  fn: (ctx: AuthedContext<P>) => Promise<Response | unknown>,
): Handler<P>;
export function route<P = Record<string, never>>(
  auth: "device",
  fn: (ctx: DeviceContext<P>) => Promise<Response | unknown>,
): Handler<P>;
export function route<P = Record<string, never>>(
  auth: "public" | "user_or_device",
  fn: (ctx: RouteContext<P>) => Promise<Response | unknown>,
): Handler<P>;
export function route<P>(auth: Auth, fn: (ctx: AuthedContext<P> & DeviceContext<P>) => Promise<Response | unknown>) {
  return async (req: Request, ctx: NextCtx<P>): Promise<Response> => {
    try {
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) assertSameOrigin(req);
      const db = await getDb();
      let user: SessionUser | null = null;
      let device: DeviceInfo | null = null;

      const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
      if (bearer && (auth === "device" || auth === "user_or_device")) {
        device = await authenticateDevice(db, bearer, clientIp(req));
        if (!device) throw new AppError(401, "invalid_device_token", "Unknown or revoked device token");
      } else if (auth !== "device") {
        user = await getSessionUser(db, readCookie(req.headers.get("cookie"), SESSION_COOKIE));
      }

      if ((auth === "user" || auth === "member" || auth === "admin") && !user) throw unauthorized();
      if (auth === "admin" && user?.role !== "admin") throw forbidden();
      // Default deny: viewers reach only routes that explicitly allow them ("member").
      if ((auth === "user" || auth === "user_or_device") && user?.role === "viewer") throw forbidden("Viewers can only read the event, its people and its updates");
      if (auth === "device" && !device) throw unauthorized();
      if (auth === "user_or_device" && !user && !device) throw unauthorized();

      const params = ((await ctx?.params) ?? {}) as P;
      // The overloads guarantee handlers only see what their auth level ensures.
      const result = await fn({ req, db, params, user, device } as AuthedContext<P> & DeviceContext<P>);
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
