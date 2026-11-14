import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { EVENT_STATUSES, ITEM_STATUSES, USER_ROLES } from "@resonance/shared";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

export const userRole = pgEnum("user_role", USER_ROLES);
export const eventStatus = pgEnum("event_status", EVENT_STATUSES);
export const itemStatus = pgEnum("item_status", ITEM_STATUSES);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: userRole("role").notNull().default("coordinator"),
    isActive: boolean("is_active").notNull().default(true),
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

export type User = typeof users.$inferSelect;
export type Event = typeof events.$inferSelect;
export type ProgramItem = typeof programItems.$inferSelect;
export type EventActivity = typeof eventActivity.$inferSelect;
