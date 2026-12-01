"use client";

/** Thin fetch wrapper for the platform REST API used by the coordinator app. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  // A Blob (e.g. a photo) is sent as-is with its own type; anything else as JSON.
  const raw = typeof Blob !== "undefined" && init.body instanceof Blob ? init.body : null;
  const res = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: init.body === undefined ? undefined : { "content-type": raw ? raw.type || "application/octet-stream" : "application/json" },
    body: init.body === undefined ? undefined : raw ?? JSON.stringify(init.body),
    credentials: "same-origin",
    cache: "no-store",
  });
  if (res.status === 401 && !path.startsWith("/api/auth/login")) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `/login?next=${next}`;
    throw new ApiError(401, "unauthorized", "Signed out");
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? `Request failed (${res.status})`, e.details);
  }
  return data as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "validation_error" && Array.isArray(err.details)) {
      return (err.details as { path: string; message: string }[])
        .map((d) => (d.path ? `${d.path}: ${d.message}` : d.message))
        .join("; ");
    }
    return err.message;
  }
  if (err instanceof TypeError) return "Network error — check your connection.";
  return err instanceof Error ? err.message : String(err);
}
