import type { Command, DisplayContent, ResolvedFile } from "@resonance/shared";

export type RendererStatus = Pick<DisplayContent, "page" | "pageCount" | "playback" | "position" | "duration" | "volume" | "zoom" | "error"> & {
  /** Set when the renderer moved to another file than the one opened (image slideshow). */
  showing?: ResolvedFile;
};

export interface RenderContext {
  stage: HTMLElement;
  playlist: ResolvedFile[];
  autoplay: boolean;
  /** Renderer state changed (page turned, playback position…). */
  onChange: () => void;
  /** Playback was blocked by the browser autoplay policy. */
  onNeedsInteraction: () => void;
}

/** Common interface every content renderer implements. */
export interface Renderer {
  open(file: ResolvedFile, ctx: RenderContext): Promise<void>;
  /** Executes a command; throws an Error with a user-facing message if unsupported. */
  command(cmd: Command): Promise<void>;
  status(): RendererStatus;
  /** Pause anything audible/moving (holding screen). */
  suspend(): void;
  /** Holding screen removed again (optional). */
  resume?(): void;
  close(): void;
}

export class Unsupported extends Error {
  constructor(what: string, cmd: Command["type"]) {
    super(`${cmd.replace(/_/g, " ").toLowerCase()} is not available for ${what}`);
  }
}

export const baseStatus = (): RendererStatus => ({
  page: null,
  pageCount: null,
  playback: "idle",
  position: null,
  duration: null,
  volume: null,
  zoom: null,
  error: null,
});
