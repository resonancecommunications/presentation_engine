import { z } from "zod";
import { FILE_CATEGORIES } from "./files.ts";
import { TIMER_ACTIONS, TIMER_CORNERS, TIMER_LABEL_MAX, TIMER_MAX_SECONDS, TIMER_STYLES, type TimerState } from "./timer.ts";

/**
 * Presentation control protocol (WebSocket over the venue LAN).
 *
 *   controller (tablet / operator console) ──► receiver ──► display (fullscreen viewer)
 *
 * Every command carries a client-generated id. The receiver validates it,
 * resolves files to verified local copies, forwards it to the display and
 * acknowledges the controller only after the display executed it (or with an
 * error / timeout). Re-sent ids are answered from a cache, so retries after a
 * dropped connection are safe.
 */

export const COMMAND_TYPES = [
  "OPEN_FILE",
  "CLOSE_FILE",
  "PLAY",
  "PAUSE",
  "RESUME",
  "STOP",
  "NEXT",
  "PREVIOUS",
  "SEEK",
  "SET_VOLUME",
  "SET_ZOOM",
  "SHOW_HOLDING_SCREEN",
  "RETURN_TO_EVENT",
  "TIMER",
] as const;
export type CommandType = (typeof COMMAND_TYPES)[number];

/** Fit modes for a screen whose shape differs from the content (LED walls, portrait screens). */
export const SCREEN_FITS = ["contain", "cover", "stretch"] as const;
export type ScreenFit = (typeof SCREEN_FITS)[number];

/** Every command may name the screen it is for; without one it goes to the main screen. */
const sc = { screen: z.string().min(1).max(64).optional() };

export const commandSchema = z.discriminatedUnion("type", [
  z.object({
    ...sc,
    type: z.literal("OPEN_FILE"),
    eventId: z.uuid(),
    fileId: z.uuid(),
    /** Program item the file is opened for; enables image slideshows across the item's images. */
    itemId: z.uuid().optional(),
    autoplay: z.boolean().optional(),
  }),
  z.object({ ...sc, type: z.literal("CLOSE_FILE") }),
  z.object({
    ...sc,
    type: z.literal("PLAY"),
    /** Image slideshow interval in seconds. */
    intervalSeconds: z.number().min(1).max(600).optional(),
  }),
  z.object({ ...sc, type: z.literal("PAUSE") }),
  z.object({ ...sc, type: z.literal("RESUME") }),
  z.object({ ...sc, type: z.literal("STOP") }),
  z.object({ ...sc, type: z.literal("NEXT") }),
  z.object({ ...sc, type: z.literal("PREVIOUS") }),
  z.object({
    ...sc,
    type: z.literal("SEEK"),
    /** Seconds for audio/video; 1-based page / slide / image number for paged content. */
    position: z.number().min(0),
  }),
  z.object({ ...sc, type: z.literal("SET_VOLUME"), volume: z.number().min(0).max(1) }),
  z.object({ ...sc, type: z.literal("SET_ZOOM"), zoom: z.union([z.literal("fit"), z.number().min(0.1).max(8)]) }),
  z.object({ ...sc, type: z.literal("SHOW_HOLDING_SCREEN"), message: z.string().max(200).optional() }),
  z.object({ ...sc, type: z.literal("RETURN_TO_EVENT") }),
  /** Stage countdown timer; handled by the receiver itself (see timer.ts). */
  z.object({
    ...sc,
    type: z.literal("TIMER"),
    action: z.enum(TIMER_ACTIONS),
    seconds: z.number().int().min(-TIMER_MAX_SECONDS).max(TIMER_MAX_SECONDS).optional(),
    label: z.string().max(TIMER_LABEL_MAX).optional(),
    style: z.enum(TIMER_STYLES).optional(),
    corner: z.enum(TIMER_CORNERS).optional(),
  }),
]);
export type Command = z.infer<typeof commandSchema>;

export const PLAYBACK_STATES = ["idle", "loading", "playing", "paused", "stopped", "ended", "error"] as const;
export type PlaybackState = (typeof PLAYBACK_STATES)[number];

/** What the display reports about the content it shows. */
export const displayContentSchema = z.object({
  eventId: z.uuid(),
  fileId: z.uuid(),
  itemId: z.uuid().nullable(),
  name: z.string(),
  category: z.enum(FILE_CATEGORIES),
  /** 1-based current page / slide / image (paged content only). */
  page: z.number().int().nullable(),
  pageCount: z.number().int().nullable(),
  playback: z.enum(PLAYBACK_STATES),
  /** Seconds (media only). */
  position: z.number().nullable(),
  duration: z.number().nullable(),
  volume: z.number().nullable(),
  zoom: z.union([z.literal("fit"), z.number()]).nullable(),
  error: z.string().nullable(),
});
export type DisplayContent = z.infer<typeof displayContentSchema>;

export const screenInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
  width: z.number(),
  height: z.number(),
  primary: z.boolean(),
  /** The screen the presentation window is on. */
  presentation: z.boolean(),
});
export type ScreenInfo = z.infer<typeof screenInfoSchema>;

/** One presentation screen (a display window) and what it shows. */
export interface ScreenState {
  /** Electron display id, or "main" in plain-browser mode. */
  id: string;
  /** 1-based, left to right. */
  number: number;
  label: string;
  connected: boolean;
  current: DisplayContent | null;
  holding: { active: boolean; message: string | null };
  needsInteraction: boolean;
  /** The transition video between program items is playing on this screen. */
  transitioning?: boolean;
  fit: ScreenFit;
  width: number | null;
  height: number | null;
}

export interface LocalEventSummary {
  id: string;
  title: string;
  startsAt: string;
  revision: string;
  syncedAt: string;
  totalFiles: number;
  syncedFiles: number;
  /** All files assigned to program items are present and verified. */
  ready: boolean;
  /** Platform status of the event as of the last sync (draft, live, completed…). */
  status: string;
  /** Size of the event's files on this computer. */
  sizeBytes: number;
}

export interface ReceiverState {
  receiver: {
    version: string;
    deviceName: string | null;
    /** Connected to a platform (false = offline-only, local files). */
    platformConfigured: boolean;
    /** The platform this computer is connected to (joined from the desktop app or configured). */
    platformUrl?: string | null;
    /** The event this computer joined from the desktop app (one at a time). */
    joinedEvent?: { id: string; title: string } | null;
    /**
     * An administrator revoked this computer: it disconnected, deleted its event
     * files and unpaired its tablets. Cleared when it joins an event again.
     */
    removed?: { at: string; platformUrl: string | null } | null;
    /** Events the platform has this computer on, at the last sync (null = not known yet / offline). 0 = shows "Join an event". */
    assignedEvents?: number | null;
    /** Platform reachable at the last attempt. */
    platformOnline: boolean;
    lastSyncAt: string | null;
    syncing: boolean;
    syncError: string | null;
  };
  display: {
    connected: boolean;
    /** Known screens (Electron shell only; null in plain-browser mode). */
    screens: ScreenInfo[] | null;
    /** Browser blocked autoplay with sound; an operator must click the display once. */
    needsInteraction: boolean;
  };
  /** The main screen's content (kept for single-screen clients; see `screens`). */
  current: DisplayContent | null;
  holding: { active: boolean; message: string | null };
  /** Every presentation screen, in order; the first connected one is the main screen. */
  screens: ScreenState[];
  timer: TimerState;
  events: LocalEventSummary[];
  controllers: number;
}

// ------------------------------------------------------------------ messages

export const clientHelloSchema = z.discriminatedUnion("role", [
  z.object({ type: z.literal("hello"), role: z.literal("controller"), token: z.string().min(1).max(200) }),
  z.object({ type: z.literal("hello"), role: z.literal("display"), screen: z.string().min(1).max(64).optional() }),
]);

export const controllerMessageSchema = z.object({
  type: z.literal("command"),
  id: z.string().min(1).max(64),
  command: commandSchema,
});

export const displayMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("result"), id: z.string(), ok: z.boolean(), error: z.string().nullable().optional() }),
  z.object({
    type: z.literal("status"),
    current: displayContentSchema.nullable(),
    needsInteraction: z.boolean().optional(),
    transitioning: z.boolean().optional(),
  }),
]);

/** File details the receiver attaches when telling the display to open something. */
export interface ResolvedFile {
  eventId: string;
  fileId: string;
  itemId: string | null;
  name: string;
  category: (typeof FILE_CATEGORIES)[number];
  mimeType: string;
  /**
   * file:    a verified local file at `url` (receiver-relative)
   * package: an extracted ZIP web package; `url` is its entry page
   * link:    a live website; `url` is the external address (needs internet)
   */
  kind: "file" | "package" | "link";
  url: string;
}

export type ServerMessage =
  /** serverTime: the receiver's clock (epoch ms), so controllers can show a running timer correctly. */
  | { type: "welcome"; role: "controller" | "display"; state: ReceiverState; serverTime: number }
  | { type: "state"; state: ReceiverState; serverTime: number }
  /** To the display: the timer changed. */
  | { type: "timer"; timer: TimerState }
  /** To a display: its screen's settings (label, number, fit) changed. */
  | { type: "screen"; screen: ScreenState }
  /** To every display: show its number for a few seconds (operator's Identify). */
  | { type: "identify" }
  | { type: "ack"; id: string; ok: boolean; error: string | null }
  | {
      type: "execute";
      id: string;
      command: Command;
      /** OPEN_FILE: the file, plus the item's other images for slideshows. */
      file?: ResolvedFile;
      playlist?: ResolvedFile[];
      event?: { id: string; title: string };
      /** OPEN_FILE of another program item: the transition video to play first (receiver-relative url). */
      transition?: { url: string; mimeType: string };
    }
  | { type: "error"; message: string };

/** How long the receiver waits for the display to execute a command. */
export const COMMAND_TIMEOUT_MS = 8000;
export const RECEIVER_DEFAULT_PORT = 7420;
