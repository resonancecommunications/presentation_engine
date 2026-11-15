import { z } from "zod";
import { commandSchema } from "./protocol.ts";

/** Event execution: checklists, readiness and the platform → receiver relay. */

// ----------------------------------------------------------------- checklist

export const CHECKLIST_SECTIONS = ["before", "during", "after"] as const;
export type ChecklistSection = (typeof CHECKLIST_SECTIONS)[number];

export const CHECKLIST_SECTION_LABELS: Record<ChecklistSection, string> = {
  before: "Before the event",
  during: "During the event",
  after: "After the event",
};

/** Starter checklist a coordinator can add to any event and then edit. */
export const DEFAULT_CHECKLIST: { section: ChecklistSection; title: string }[] = [
  { section: "before", title: "Presentation computer assigned, on the venue network and synced" },
  { section: "before", title: "Readiness check passed" },
  { section: "before", title: "Projector / LED tested with a sample file" },
  { section: "before", title: "Audio levels checked" },
  { section: "before", title: "Holding screen tested" },
  { section: "before", title: "Latest presenter files confirmed with speakers" },
  { section: "before", title: "Tablet paired with live control" },
  { section: "during", title: "Walk-in holding screen / music running" },
  { section: "during", title: "Program timing monitored; delays communicated" },
  { section: "after", title: "Event marked completed" },
  { section: "after", title: "Coordinator remarks recorded" },
  { section: "after", title: "Equipment collected and packed" },
];

export const checklistCreateSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(300),
  section: z.enum(CHECKLIST_SECTIONS).default("before"),
});

export const checklistUpdateSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  section: z.enum(CHECKLIST_SECTIONS).optional(),
  done: z.boolean().optional(),
});

// ----------------------------------------------------------------- readiness

export const READINESS_LEVELS = ["ok", "warning", "error"] as const;
export type ReadinessLevel = (typeof READINESS_LEVELS)[number];

export interface ReadinessCheck {
  id: string;
  level: ReadinessLevel;
  title: string;
  detail: string | null;
  deviceId?: string;
  fileId?: string;
}

export interface ReadinessReport {
  ready: boolean;
  checkedAt: string;
  counts: Record<ReadinessLevel, number>;
  checks: ReadinessCheck[];
}

/** Storage numbers a receiver reports with its heartbeat. */
export interface ReceiverStorage {
  dataDir: string;
  writable: boolean;
  freeBytes: number | null;
  totalBytes: number | null;
}

// --------------------------------------------------------------------- relay

/**
 * Platform → receiver relay. The receiver keeps one outbound long-poll open
 * (no inbound connections to the venue network). Coordinators' commands from
 * the workspace and maintenance tasks travel down; results travel back.
 */
export const RELAY_TASKS = ["sync", "verify"] as const;
export type RelayTask = (typeof RELAY_TASKS)[number];

export type RelayMessage =
  | { id: string; kind: "command"; command: z.infer<typeof commandSchema> }
  | { id: string; kind: "task"; task: RelayTask; eventId: string }
  /** Administrator unpairs a tablet (controllers cannot unpair themselves). */
  | { id: string; kind: "unpair"; controllerId: string }
  /**
   * Live control from the workspace: the receiver answers with its pairing PIN
   * and control addresses (for the "Share to device" QR code) and, when
   * `browser` is given, pairs that browser and returns its controller token.
   */
  | { id: string; kind: "pair_link"; browser?: { name: string; id: string } };

/** What a receiver answers to `pair_link`. */
export const pairLinkSchema = z.object({
  pin: z.string().regex(/^\d{6}$/),
  controlUrls: z.array(z.url().max(300)).max(10),
  token: z.string().startsWith("rctl_").max(200).optional(),
});
export type PairLink = z.infer<typeof pairLinkSchema>;

export const relayResultSchema = z.object({
  id: z.string().min(1).max(80),
  ok: z.boolean(),
  error: z.string().max(500).nullable().optional(),
  /** Answer to `pair_link`. */
  pairLink: pairLinkSchema.optional(),
});
export type RelayResult = z.infer<typeof relayResultSchema>;

export const relayCommandRequestSchema = z.object({ command: commandSchema });

/** How long the platform holds a relay poll open, and how long it waits for a command result. */
export const RELAY_POLL_SECONDS = 25;
export const RELAY_RESULT_TIMEOUT_MS = 12_000;
