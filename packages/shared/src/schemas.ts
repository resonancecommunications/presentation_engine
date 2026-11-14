import { z } from "zod";
import { EVENT_STATUSES, ITEM_STATUSES, USER_ROLES } from "./domain.ts";

/** ISO-8601 timestamp (with Z or offset) parsed into a Date. */
const isoDate = z.iso.datetime({ offset: true }).transform((s) => new Date(s));

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "" ? null : v));

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "" || v === null ? null : v));

/** Optimistic concurrency token. Clients send back the version they edited. */
const version = z.number().int().min(1);

// ---------------------------------------------------------------- auth/users

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(200),
});

export const userCreateSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(1).max(120),
  password: z.string().min(10, "Password must be at least 10 characters").max(200),
  role: z.enum(USER_ROLES).default("coordinator"),
});

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(10, "Password must be at least 10 characters").max(200),
});

// -------------------------------------------------------------------- events

const eventFields = {
  title: z.string().trim().min(1, "Title is required").max(200),
  description: optionalText(5000),
  venue: optionalText(300),
  startsAt: isoDate,
  endsAt: isoDate,
  coordinatorId: z.uuid().nullable().optional(),
  remarks: optionalText(10000),
};

export const eventCreateSchema = z
  .object(eventFields)
  .refine((e) => e.endsAt >= e.startsAt, {
    message: "End time must be after start time",
    path: ["endsAt"],
  });

export const eventUpdateSchema = z
  .object({
    title: eventFields.title.optional(),
    description: nullableText(5000),
    venue: nullableText(300),
    startsAt: isoDate.optional(),
    endsAt: isoDate.optional(),
    coordinatorId: z.uuid().nullable().optional(),
    remarks: nullableText(10000),
    version,
  })
  .refine((e) => !e.startsAt || !e.endsAt || e.endsAt >= e.startsAt, {
    message: "End time must be after start time",
    path: ["endsAt"],
  });

export const eventStatusSchema = z.object({ status: z.enum(EVENT_STATUSES) });

export const eventListQuerySchema = z.object({
  status: z.enum(EVENT_STATUSES).optional(),
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

// ------------------------------------------------------------- program items

export const programItemCreateSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  description: optionalText(5000),
  plannedStart: isoDate,
  durationMinutes: z.number().int().min(0).max(24 * 60),
  remarks: optionalText(5000),
});

export const programItemUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: nullableText(5000),
  plannedStart: isoDate.optional(),
  durationMinutes: z.number().int().min(0).max(24 * 60).optional(),
  remarks: nullableText(5000),
  /** Manual corrections of recorded times. */
  actualStart: isoDate.nullable().optional(),
  actualEnd: isoDate.nullable().optional(),
  version,
});

export const itemStatusSchema = z.object({
  status: z.enum(ITEM_STATUSES),
  /**
   * When starting an item, automatically complete whichever item is currently
   * in progress. This is the normal "advance to next" live behaviour.
   */
  completePrevious: z.boolean().default(true),
});

export const reorderSchema = z.object({
  itemIds: z.array(z.uuid()).min(1).max(1000),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type UserCreateInput = z.infer<typeof userCreateSchema>;
export type EventCreateInput = z.infer<typeof eventCreateSchema>;
export type EventUpdateInput = z.infer<typeof eventUpdateSchema>;
export type ProgramItemCreateInput = z.infer<typeof programItemCreateSchema>;
export type ProgramItemUpdateInput = z.infer<typeof programItemUpdateSchema>;
export type ItemStatusInput = z.infer<typeof itemStatusSchema>;
