"use client";

import { ApiError } from "./api";

/**
 * Streams a File to an upload endpoint as the raw request body (XHR so we get
 * upload progress). The server hashes and validates it while writing to disk.
 */
export function uploadFile<T>(url: string, file: File, onProgress?: (fraction: number) => void, method: "POST" | "PUT" = "POST"): { promise: Promise<T>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const sep = url.includes("?") ? "&" : "?";
  const promise = new Promise<T>((resolve, reject) => {
    xhr.open(method, `${url}${sep}filename=${encodeURIComponent(file.name)}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data: { error?: { code?: string; message?: string } } | null = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else if (xhr.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
        reject(new ApiError(401, "unauthorized", "Signed out"));
      } else reject(new ApiError(xhr.status, data?.error?.code ?? "error", data?.error?.message ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Network error during upload"));
    xhr.onabort = () => reject(new ApiError(0, "aborted", "Upload cancelled"));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}
