import { z } from "zod";
import { commandSchema } from "./protocol.ts";

/** Event execution: checklists, readiness and the platform → receiver relay. */

// ----------------------------------------------------------------- checklist

export const CHECKLIST_SECTIONS = ["before", "during", "after"] as const;
export type ChecklistSection = (typeof CHECKLIST_SECTIONS)[number];

export const CHECKLIST_SECTION_LABELS: Record<ChecklistSection, string> = {
  before: "Before the Event",
  during: "During the Event",
  after: "After the Event",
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

export type ChecklistTemplateItem = { section: ChecklistSection; title: string };

const b = (title: string): ChecklistTemplateItem => ({ section: "before", title });
const d = (title: string): ChecklistTemplateItem => ({ section: "during", title });
const a = (title: string): ChecklistTemplateItem => ({ section: "after", title });

/**
 * Premade checklists by type of event, seeded into the editable templates
 * (Checklists page) by migration 0009. Coordinators pick one with "Add Starter Checklist".
 */
export const CHECKLIST_TEMPLATE_PRESETS: { name: string; description: string; items: ChecklistTemplateItem[] }[] = [
  { name: "General event", description: "The essentials for any event with screens.", items: DEFAULT_CHECKLIST },
  {
    name: "Conference",
    description: "Multi-session days with several speakers and decks.",
    items: [
      b("Presentation computer assigned, on the venue network and synced"),
      b("Readiness check passed"),
      b("Final decks collected from every speaker"),
      b("Speaker running order confirmed with the stage manager"),
      b("Session title slides and holding screens ready"),
      b("Confidence monitor and stage timer tested"),
      b("Lapel and handheld mics charged and tested"),
      b("Tablet paired with live control"),
      b("Speaker briefing and tech rehearsal done"),
      d("Walk-in holding screen / music running"),
      d("Each speaker's deck opened before they walk on"),
      d("Session timing monitored; delays communicated"),
      d("Breaks announced on the holding screen"),
      a("Event marked completed"),
      a("Speaker decks archived or deleted as agreed"),
      a("Coordinator remarks recorded"),
      a("Equipment collected and packed"),
    ],
  },
  {
    name: "Corporate meeting",
    description: "Town halls, board meetings and internal briefings.",
    items: [
      b("Presentation computer assigned and synced"),
      b("Readiness check passed"),
      b("Agenda and decks confirmed with the organizer"),
      b("Confidential files restricted to this event"),
      b("Video call link tested on the room system"),
      b("Room mics and speakers checked"),
      d("Agenda shown at walk-in"),
      d("Remote participants can see and hear the room"),
      d("Q&A and timing monitored"),
      a("Event marked completed"),
      a("Confidential files removed from the presentation computer"),
      a("Coordinator remarks recorded"),
    ],
  },
  {
    name: "Product launch",
    description: "Keynote-style reveals with video, music and press.",
    items: [
      b("Presentation computer assigned and synced"),
      b("Readiness check passed"),
      b("Embargoed files kept on this event only"),
      b("Reveal video played end to end on the main screen"),
      b("Walk-in music and stings cued"),
      b("Lighting and screen cues rehearsed with the show caller"),
      b("Press and livestream feed tested"),
      b("Backup computer synced with the same files"),
      d("Walk-in loop running"),
      d("Reveal cue called and played"),
      d("Press Q&A timing monitored"),
      a("Event marked completed"),
      a("Press assets shared"),
      a("Coordinator remarks recorded"),
      a("Equipment collected and packed"),
    ],
  },
  {
    name: "Gala & awards",
    description: "Dinners, award ceremonies and celebrations.",
    items: [
      b("Presentation computer assigned and synced"),
      b("Readiness check passed"),
      b("Nominee and winner slides checked for spelling"),
      b("Winner order sealed and confirmed with the host"),
      b("Walk-up music cued for each award"),
      b("Sponsor loop ready for dinner"),
      b("Host script matches the slide order"),
      d("Sponsor loop running during dinner"),
      d("Award slides advanced with the host"),
      d("Program timing monitored around courses"),
      a("Event marked completed"),
      a("Winner list shared with the organizer"),
      a("Coordinator remarks recorded"),
      a("Equipment collected and packed"),
    ],
  },
  {
    name: "Concert / live show",
    description: "Performances with LED screens and playback.",
    items: [
      b("Presentation computer assigned and synced"),
      b("Readiness check passed"),
      b("Setlist matches the program items"),
      b("Song visuals played end to end on the LED wall"),
      b("Playback audio routed and levels checked"),
      b("Countdown and intro video ready"),
      b("Sound and visuals rehearsed with the band"),
      d("Doors loop running"),
      d("Visuals switched with each song"),
      d("Set timing monitored against curfew"),
      a("Event marked completed"),
      a("Coordinator remarks recorded"),
      a("Equipment collected and packed"),
    ],
  },
  {
    name: "Hybrid / livestream",
    description: "Events with a remote audience watching online.",
    items: [
      b("Presentation computer assigned and synced"),
      b("Readiness check passed"),
      b("Stream destination and key tested"),
      b("Program feed to the stream encoder checked"),
      b("Remote presenters connected and audio checked"),
      b("Lower thirds and holding slides ready"),
      b("Backup internet connection tested"),
      d("Pre-show holding screen live on the stream"),
      d("Stream health and chat monitored"),
      d("Program timing monitored"),
      a("Event marked completed"),
      a("Recording saved and shared"),
      a("Coordinator remarks recorded"),
    ],
  },
  {
    name: "Wedding",
    description: "Ceremonies and receptions with photo slideshows.",
    items: [
      b("Presentation computer assigned and synced"),
      b("Readiness check passed"),
      b("Photo slideshow and videos approved by the couple"),
      b("First dance and entrance music cued"),
      b("Speeches order confirmed with the MC"),
      b("Mics tested for speeches"),
      d("Welcome slideshow running"),
      d("Entrance and first dance cues played"),
      d("Speeches timing monitored"),
      a("Event marked completed"),
      a("Slideshow files handed over to the couple"),
      a("Equipment collected and packed"),
    ],
  },
];

/** Built-in illustrations for checklist templates (Checklists page). */
export const CHECKLIST_ART = ["general", "conference", "corporate", "launch", "gala", "concert", "hybrid", "wedding", "graduation", "checklist"] as const;
export type ChecklistArt = (typeof CHECKLIST_ART)[number];
export const checklistArtSchema = z.strictObject({ art: z.enum(CHECKLIST_ART).nullable() });

export const checklistTemplateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  description: z.string().trim().max(300).optional().default(""),
  items: z
    .array(z.object({ section: z.enum(CHECKLIST_SECTIONS), title: z.string().trim().min(1).max(300) }))
    .max(200),
});
export type ChecklistTemplateInput = z.infer<typeof checklistTemplateSchema>;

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
   * and control addresses (for the "Share to Device" QR code) and, when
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
