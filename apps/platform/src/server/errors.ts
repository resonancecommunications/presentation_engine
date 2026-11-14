/** Domain errors thrown by services and mapped to HTTP responses by the route wrapper. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what: string) => new AppError(404, "not_found", `${what} not found`);
export const unauthorized = () => new AppError(401, "unauthorized", "Authentication required");
export const forbidden = (msg = "You do not have permission to do this") =>
  new AppError(403, "forbidden", msg);
export const conflict = (msg: string, details?: unknown) =>
  new AppError(409, "conflict", msg, details);
export const invalidState = (msg: string) => new AppError(422, "invalid_state", msg);
export const tooManyRequests = (msg: string) => new AppError(429, "rate_limited", msg);
