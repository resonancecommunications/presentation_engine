import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  primaryKey,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { CHECKLIST_SECTIONS, EVENT_STATUSES, FILE_CATEGORIES, ITEM_STATUSES, SYNC_STATUSES, TRANSITION_MODES, USER_ROLES } from "@resonance/shared";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

export const userRole = pgEnum("user_role", USER_ROLES);
export const eventStatus = pgEnum("event_status", EVENT_STATUSES);
export const itemStatus = pgEnum("item_status", ITEM_STATUSES);
export const fileCategory = pgEnum("file_category", FILE_CATEGORIES);
export const syncStatus = pgEnum("sync_status", SYNC_STATUSES);
export const checklistSection = pgEnum("checklist_section", CHECKLIST_SECTIONS);
export const memberAccess = pgEnum("member_access", ["viewer", "staff"]);
export const transitionMode = pgEnum("transition_mode", TRANSITION_MODES);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: userRole("role").notNull().default("coordinator"),
    isActive: boolean("is_active").notNull().default(true),
    /** Profile photo in file storage (users/<id>/<uuid>), resized to 256px by the browser. */
    photoKey: text("photo_key"),
    photoMime: text("photo_mime"),
    photoUpdatedAt: ts("photo_updated_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
);

/** Server-side sessions. `id` is the SHA-256 of the cookie token, never the token itself. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: ts("expires_at").notNull(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    description: text("description"),
    venue: text("venue"),
    startsAt: ts("starts_at").notNull(),
    endsAt: ts("ends_at").notNull(),
    status: eventStatus("status").notNull().default("draft"),
    coordinatorId: uuid("coordinator_id").references(() => users.id, { onDelete: "set null" }),
    remarks: text("remarks"),
    wentLiveAt: ts("went_live_at"),
    completedAt: ts("completed_at"),
    /** When the current status was set (the coordinator's action time; offline ops may be older than now). */
    statusChangedAt: ts("status_changed_at"),
    /**
     * Presentation computers join the event from the desktop app with this
     * 6-digit PIN (admin only). Null = joining closed. Stored readable: the
     * administrator reads it out to the technician.
     */
    joinPin: text("join_pin"),
    joinOpenedAt: ts("join_opened_at"),
    /** Wrong PINs since joining was opened; joining closes after too many. */
    joinFailures: integer("join_failures").notNull().default(0),
    /**
     * Viewers join the event by scanning a QR code with this secret (admin
     * only). Null = closed. Stored readable: the administrator shows it again.
     */
    viewerInvite: text("viewer_invite"),
    viewerInviteOpenedAt: ts("viewer_invite_opened_at"),
    /** Transition video between program items: the event's own (custom) or none. */
    transitionMode: transitionMode("transition_mode").notNull().default("off"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    /** Optimistic concurrency / sync version. Incremented on every change. */
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("events_starts_at_idx").on(t.startsAt), index("events_status_idx").on(t.status)],
);

export const programItems = pgTable(
  "program_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    plannedStart: ts("planned_start").notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(0),
    status: itemStatus("status").notNull().default("pending"),
    actualStart: ts("actual_start"),
    actualEnd: ts("actual_end"),
    /** When the current status was set (the coordinator's action time). Used for last-action-wins sync. */
    statusChangedAt: ts("status_changed_at"),
    remarks: text("remarks"),
    displayOrder: integer("display_order").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("program_items_event_order_idx").on(t.eventId, t.displayOrder)],
);

/** Append-only history of what happened to an event (audit + execution record). */
export const eventActivity = pgTable(
  "event_activity",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("event_activity_event_idx").on(t.eventId, t.createdAt)],
);

/**
 * A logical event file. Content lives in file_versions; program items link to
 * the logical file so a re-upload propagates everywhere.
 */
export const eventFiles = pgTable(
  "event_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    category: fileCategory("category").notNull(),
    currentVersion: integer("current_version").notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("event_files_event_idx").on(t.eventId)],
);

export const fileVersions = pgTable(
  "file_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fileId: uuid("file_id")
      .notNull()
      .references(() => eventFiles.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    originalName: text("original_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    /** Key in the file storage backend. */
    storageKey: text("storage_key").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    uploadedAt: ts("uploaded_at").notNull().defaultNow(),
  },
  (t) => [unique("file_versions_file_version_unique").on(t.fileId, t.version)],
);

export const programItemFiles = pgTable(
  "program_item_files",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => programItems.id, { onDelete: "cascade" }),
    fileId: uuid("file_id")
      .notNull()
      .references(() => eventFiles.id, { onDelete: "cascade" }),
    displayOrder: integer("display_order").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.fileId] }), index("program_item_files_file_idx").on(t.fileId)],
);

/** Registered presentation computers. Authenticate with a bearer token (only its hash is stored). */
export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    lastSeenAt: ts("last_seen_at"),
    lastIp: text("last_ip"),
    revokedAt: ts("revoked_at"),
    /** LAN URLs where the receiver's live-control page is reachable (from heartbeat). */
    controlUrls: jsonb("control_urls").$type<string[]>(),
    appVersion: text("app_version"),
    /** Last status snapshot reported by the receiver (displays, current content, readiness). */
    lastStatus: jsonb("last_status").$type<Record<string, unknown>>(),
  },
  (t) => [uniqueIndex("devices_token_hash_unique").on(t.tokenHash)],
);

/** Which presentation computers serve which events. Devices only see assigned events. */
export const eventDevices = pgTable(
  "event_devices",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    assignedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.deviceId] }), index("event_devices_device_idx").on(t.deviceId)],
);

/** Latest reported local state of each file on each device. */
export const deviceFileStatus = pgTable(
  "device_file_status",
  {
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    fileId: uuid("file_id")
      .notNull()
      .references(() => eventFiles.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    status: syncStatus("status").notNull(),
    error: text("error"),
    reportedAt: ts("reported_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.deviceId, t.fileId] })],
);

/** Per-event execution checklist. */
export const checklistItems = pgTable(
  "checklist_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    section: checklistSection("section").notNull().default("before"),
    title: text("title").notNull(),
    done: boolean("done").notNull().default(false),
    doneBy: uuid("done_by").references(() => users.id, { onDelete: "set null" }),
    doneAt: ts("done_at"),
    /** Last tick / untick time, for last-action-wins sync. */
    doneChangedAt: ts("done_changed_at"),
    displayOrder: integer("display_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("checklist_items_event_idx").on(t.eventId, t.section, t.displayOrder)],
);

/** Checklists by type of event (Checklists page); an event's starter checklist is copied from one. */
export const checklistTemplates = pgTable("checklist_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  items: jsonb("items").$type<{ section: "before" | "during" | "after"; title: string }[]>().notNull(),
  /** Picture: one of the built-in illustrations (null: picked from the name), or an uploaded image. */
  art: text("art"),
  imageKey: text("image_key"),
  imageMime: text("image_mime"),
  imageUpdatedAt: ts("image_updated_at"),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Offline operations received from coordinator apps: idempotency + audit of what was applied. */
export const syncOps = pgTable(
  "sync_ops",
  {
    opId: text("op_id").primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    occurredAt: ts("occurred_at").notNull(),
    receivedAt: ts("received_at").notNull().defaultNow(),
    result: text("result").notNull(),
    message: text("message"),
  },
  (t) => [index("sync_ops_event_idx").on(t.eventId, t.occurredAt)],
);

/**
 * The coordinator's written event report: one note per event day ("YYYY-MM-DD"
 * in the venue's time zone) and one for the whole event (day = "").
 */
export const reportNotes = pgTable(
  "report_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    day: text("day").notNull().default(""),
    body: text("body").notNull(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("report_notes_event_day_idx").on(t.eventId, t.day)],
);

/** Photos for the event report (per day, or for the whole event when day = ""). */
export const reportPhotos = pgTable(
  "report_photos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    day: text("day").notNull().default(""),
    caption: text("caption"),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("report_photos_event_idx").on(t.eventId, t.day, t.createdAt)],
);

/** People at the event (typed in; most have no account). */
export const eventContacts = pgTable(
  "event_contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    role: text("role").notNull().default(""),
    organization: text("organization"),
    phone: text("phone"),
    email: text("email"),
    notes: text("notes"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("event_contacts_event_idx").on(t.eventId, t.sortOrder)],
);

/**
 * People on an event. access "viewer": a viewer account may see the event.
 * access "staff": only a notification preference (staff see every event).
 */
export const eventMembers = pgTable(
  "event_members",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    access: memberAccess("access").notNull(),
    notify: boolean("notify").notNull().default(true),
    joinedAt: ts("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index("event_members_user_idx").on(t.userId)],
);

/** Updates posted to everyone on the event (viewers included). */
export const eventUpdates = pgTable(
  "event_updates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    body: text("body").notNull(),
    important: boolean("important").notNull().default(false),
    createdAt: createdAt(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [index("event_updates_event_idx").on(t.eventId, t.createdAt)],
);

/** Web Push subscriptions (one per browser / installed app). */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastOkAt: ts("last_ok_at"),
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint_idx").on(t.endpoint), index("push_subscriptions_user_idx").on(t.userId)],
);

/** Each event's own transition video (event_id is always set). */
export const transitionVideos = pgTable(
  "transition_videos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id").references(() => events.id, { onDelete: "cascade" }),
    storageKey: text("storage_key").notNull(),
    originalName: text("original_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("transition_videos_event_idx").on(t.eventId)],
);

export type User = typeof users.$inferSelect;
export type Event = typeof events.$inferSelect;
export type ProgramItem = typeof programItems.$inferSelect;
export type EventActivity = typeof eventActivity.$inferSelect;
export type EventFile = typeof eventFiles.$inferSelect;
export type FileVersion = typeof fileVersions.$inferSelect;
export type Device = typeof devices.$inferSelect;
