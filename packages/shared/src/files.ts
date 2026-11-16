import { z } from "zod";

/**
 * File vocabulary shared by the platform (upload validation, manifest),
 * the coordinator app (accept lists, labels) and the receiver (local layout).
 */

export const FILE_CATEGORIES = ["presentation", "video", "image", "audio", "document", "web_content"] as const;
export type FileCategory = (typeof FILE_CATEGORIES)[number];

export const FILE_CATEGORY_LABELS: Record<FileCategory, string> = {
  presentation: "Presentation",
  video: "Video",
  image: "Image",
  audio: "Audio",
  document: "Document",
  web_content: "Web content",
};

/** Directory names inside Resonance/Events/<eventId>/ on the presentation computer. */
export const CATEGORY_DIRS: Record<FileCategory, string> = {
  presentation: "presentations",
  video: "videos",
  image: "images",
  audio: "audio",
  document: "documents",
  web_content: "web_content",
};

/** Allowed extensions -> category and canonical MIME type. */
export const FILE_TYPES: Record<string, { category: FileCategory; mime: string }> = {
  pptx: { category: "presentation", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  ppt: { category: "presentation", mime: "application/vnd.ms-powerpoint" },
  ppsx: { category: "presentation", mime: "application/vnd.openxmlformats-officedocument.presentationml.slideshow" },
  key: { category: "presentation", mime: "application/vnd.apple.keynote" },
  odp: { category: "presentation", mime: "application/vnd.oasis.opendocument.presentation" },
  mp4: { category: "video", mime: "video/mp4" },
  m4v: { category: "video", mime: "video/x-m4v" },
  mov: { category: "video", mime: "video/quicktime" },
  webm: { category: "video", mime: "video/webm" },
  mkv: { category: "video", mime: "video/x-matroska" },
  jpg: { category: "image", mime: "image/jpeg" },
  jpeg: { category: "image", mime: "image/jpeg" },
  png: { category: "image", mime: "image/png" },
  gif: { category: "image", mime: "image/gif" },
  webp: { category: "image", mime: "image/webp" },
  svg: { category: "image", mime: "image/svg+xml" },
  mp3: { category: "audio", mime: "audio/mpeg" },
  wav: { category: "audio", mime: "audio/wav" },
  m4a: { category: "audio", mime: "audio/mp4" },
  aac: { category: "audio", mime: "audio/aac" },
  ogg: { category: "audio", mime: "audio/ogg" },
  flac: { category: "audio", mime: "audio/flac" },
  pdf: { category: "document", mime: "application/pdf" },
  html: { category: "web_content", mime: "text/html" },
  htm: { category: "web_content", mime: "text/html" },
  zip: { category: "web_content", mime: "application/zip" },
  /** Live website link: the file content is the URL (or a Windows .url shortcut). */
  url: { category: "web_content", mime: "text/uri-list" },
};

export const LINK_MIME = "text/uri-list";

/**
 * Extracts the URL from a link file: either a bare http(s) URL or a Windows
 * Internet Shortcut ("[InternetShortcut]\nURL=…"). Returns null if invalid.
 */
export function parseLinkFile(content: string): string | null {
  const text = content.replace(/^\uFEFF/, "").trim();
  const candidate = /^\[InternetShortcut\]/i.test(text) ? /^URL=(.+)$/im.exec(text)?.[1]?.trim() : text.split(/\r?\n/)[0]?.trim();
  if (!candidate || candidate.length > 2000) return null;
  try {
    const u = new URL(candidate);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export const linkCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  url: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => parseLinkFile(u) !== null, "Enter a full http:// or https:// address"),
});

export const ACCEPTED_EXTENSIONS = Object.keys(FILE_TYPES).map((e) => `.${e}`);

export function extensionOf(filename: string): string {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(filename);
  return m ? m[1]!.toLowerCase() : "";
}

/** Strips path components and control characters; keeps the name readable. */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
  return cleaned.replace(/^\.+/, "") || "file";
}

/**
 * Deterministic local filename on the presentation computer. Derived only from
 * trusted fields (uuid, integer version, whitelisted extension) plus a slug of
 * the original name, so a manifest can never cause path traversal.
 */
export function localFileName(fileId: string, version: number, originalName: string): string {
  const ext = extensionOf(originalName);
  const stem = originalName.replace(/\.[^.]*$/, "");
  const slug =
    stem
      .normalize("NFKD")
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "file";
  const safeExt = ext && FILE_TYPES[ext] ? `.${ext}` : "";
  return `${fileId}_v${version}_${slug}${safeExt}`;
}

export function localRelativePath(f: { fileId: string; version: number; originalName: string; category: FileCategory }) {
  return `${CATEGORY_DIRS[f.category]}/${localFileName(f.fileId, f.version, f.originalName)}`;
}

export const SYNC_STATUSES = ["synced", "downloading", "missing", "corrupted", "failed"] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

// ------------------------------------------------------------------ manifest

export const MANIFEST_VERSION = 1;

export const manifestFileSchema = z.object({
  fileId: z.uuid(),
  displayName: z.string(),
  category: z.enum(FILE_CATEGORIES),
  version: z.number().int().min(1),
  originalName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().min(0),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  /** True when at least one program item uses the file. */
  required: z.boolean(),
  downloadUrl: z.string(),
});

export const manifestItemSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  plannedStart: z.string(),
  durationMinutes: z.number().int(),
  displayOrder: z.number().int(),
  status: z.string(),
  fileIds: z.array(z.uuid()),
});

/** The transition video the event plays between program items (optional; older receivers ignore it). */
export const manifestTransitionSchema = z.object({
  id: z.uuid(),
  mimeType: z.string(),
  sizeBytes: z.number().int().min(0),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  downloadUrl: z.string(),
});
export type ManifestTransition = z.infer<typeof manifestTransitionSchema>;

export const eventManifestSchema = z.object({
  manifestVersion: z.literal(MANIFEST_VERSION),
  /** Content hash of event+items+files; changes whenever anything relevant changes. */
  revision: z.string(),
  generatedAt: z.string(),
  event: z.object({
    id: z.uuid(),
    title: z.string(),
    venue: z.string().nullable(),
    startsAt: z.string(),
    endsAt: z.string(),
    status: z.string(),
  }),
  items: z.array(manifestItemSchema),
  files: z.array(manifestFileSchema),
  transition: manifestTransitionSchema.nullable().optional(),
});

export type ManifestFile = z.infer<typeof manifestFileSchema>;
export type ManifestItem = z.infer<typeof manifestItemSchema>;
export type EventManifest = z.infer<typeof eventManifestSchema>;

export const syncReportSchema = z.object({
  eventId: z.uuid(),
  revision: z.string().max(128),
  files: z
    .array(
      z.object({
        fileId: z.uuid(),
        version: z.number().int().min(1),
        status: z.enum(SYNC_STATUSES),
        error: z.string().max(500).nullable().optional(),
      }),
    )
    .max(5000),
});
export type SyncReport = z.infer<typeof syncReportSchema>;

export const deviceCreateSchema = z.object({ name: z.string().trim().min(1).max(120) });
export const fileRenameSchema = z.object({ displayName: z.string().trim().min(1).max(255) });
export const itemFilesSchema = z.object({ fileIds: z.array(z.uuid()).max(200) });

export const eventDevicesSchema = z.object({ deviceIds: z.array(z.uuid()).max(50) });

export const heartbeatSchema = z.object({
  appVersion: z.string().max(40),
  controlUrls: z.array(z.string().url().max(200)).max(10),
  status: z.record(z.string(), z.unknown()).optional(),
});
export type Heartbeat = z.infer<typeof heartbeatSchema>;

// ------------------------------------------------------------- joining

/**
 * A presentation computer joins an event from the desktop app: it lists the
 * events an administrator opened for joining, then sends the event's PIN.
 */
export const JOIN_PIN_LENGTH = 6;

/** mDNS service type a platform on the local network announces (`_rcs-platform._tcp`). */
export const PLATFORM_MDNS_TYPE = "rcs-platform";

export const joinableEventSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  startsAt: z.string(),
  venue: z.string().nullable(),
});
export type JoinableEvent = z.infer<typeof joinableEventSchema>;

export const joinRequestSchema = z.object({
  eventId: z.uuid(),
  pin: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit PIN"),
  computerName: z.string().trim().min(1).max(120),
  /** Sent when this computer already has a token for this platform (rejoining keeps the same device). */
  deviceToken: z.string().startsWith("rdev_").max(200).optional(),
});
export type JoinRequest = z.infer<typeof joinRequestSchema>;

export interface JoinResult {
  device: { id: string; name: string };
  /** Present only when a new device was created: store it, it is not shown again. */
  token: string | null;
  event: JoinableEvent;
}

/** Events a device is assigned to (GET /api/devices/me/events). */
export const deviceEventSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  status: z.string(),
});
export type DeviceEvent = z.infer<typeof deviceEventSchema>;
