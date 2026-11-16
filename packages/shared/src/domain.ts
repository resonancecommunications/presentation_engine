/**
 * Core domain vocabulary shared by the platform, the coordinator app and
 * (later) the presentation receiver. Keep this file dependency-free.
 */

/**
 * admin and coordinator are staff (every event). A viewer sees only the events
 * they joined (by the administrator's QR code), read-only, and can post updates.
 */
export const USER_ROLES = ["admin", "coordinator", "viewer"] as const;
export type UserRole = (typeof USER_ROLES)[number];
export const USER_ROLE_LABELS: Record<UserRole, string> = { admin: "Administrator", coordinator: "Coordinator", viewer: "Viewer" };
export const isStaff = (role: UserRole) => role === "admin" || role === "coordinator";

/** Suggested contact roles (free text). */
export const CONTACT_ROLE_SUGGESTIONS = ["Event manager", "Stage manager", "AV technician", "Client", "Speaker", "Venue contact", "Security", "Catering"] as const;

/** How an event uses the transition video between program items. */
export const TRANSITION_MODES = ["default", "custom", "off"] as const;
export type TransitionMode = (typeof TRANSITION_MODES)[number];

export const EVENT_STATUSES = [
  "draft",
  "in_preparation",
  "ready",
  "live",
  "completed",
  "archived",
] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  draft: "Draft",
  in_preparation: "In preparation",
  ready: "Ready",
  live: "Live",
  completed: "Completed",
  archived: "Archived",
};

/**
 * Allowed event status transitions. Backwards moves exist so a coordinator
 * can correct mistakes (e.g. Ready -> In preparation when a file changes,
 * Completed -> Live if "complete" was pressed too early).
 */
export const EVENT_STATUS_TRANSITIONS: Record<EventStatus, readonly EventStatus[]> = {
  draft: ["in_preparation"],
  in_preparation: ["draft", "ready"],
  ready: ["in_preparation", "live"],
  live: ["completed"],
  completed: ["live", "archived"],
  archived: ["completed"],
};

export function canTransitionEvent(from: EventStatus, to: EventStatus): boolean {
  return EVENT_STATUS_TRANSITIONS[from].includes(to);
}

export const ITEM_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "skipped",
  "delayed",
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const ITEM_STATUS_LABELS: Record<ItemStatus, string> = {
  pending: "Pending",
  in_progress: "In progress",
  completed: "Completed",
  skipped: "Skipped",
  delayed: "Delayed",
};

/**
 * Allowed program item transitions. "delayed" means: not started yet and
 * known to be running late / postponed. Undo paths are intentionally allowed
 * because live operation produces mis-taps.
 */
export const ITEM_STATUS_TRANSITIONS: Record<ItemStatus, readonly ItemStatus[]> = {
  pending: ["in_progress", "skipped", "delayed"],
  delayed: ["in_progress", "skipped", "pending"],
  in_progress: ["completed", "pending", "skipped"],
  completed: ["in_progress", "pending"],
  skipped: ["pending", "in_progress"],
};

export function canTransitionItem(from: ItemStatus, to: ItemStatus): boolean {
  return ITEM_STATUS_TRANSITIONS[from].includes(to);
}

export interface ActualTimes {
  actualStart: Date | null;
  actualEnd: Date | null;
}

/**
 * Timestamp side-effects of an item status change.
 * - in_progress: stamp actualStart (keep an existing one when reopening), clear actualEnd
 * - completed:   stamp actualEnd (actualStart stays as recorded, may be null)
 * - pending / delayed / skipped: clear both (the item did not run)
 */
export function applyItemStatusTimes(
  current: ActualTimes,
  to: ItemStatus,
  now: Date,
): ActualTimes {
  switch (to) {
    case "in_progress":
      return { actualStart: current.actualStart ?? now, actualEnd: null };
    case "completed":
      return { actualStart: current.actualStart, actualEnd: now };
    case "pending":
    case "delayed":
    case "skipped":
      return { actualStart: null, actualEnd: null };
  }
}
