import type { Command, PlaybackState, ResolvedFile } from "@resonance/shared";
import { baseStatus, Unsupported, type RenderContext, type Renderer, type RendererStatus } from "./types";

const SKIP_SECONDS = 10;

/** The Resonance signal mark, as on the event and holding screens (display.html). */
const BRAND_MARK =
  '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="2.6" fill="#01d2b2"/><path d="M7.4 7.4a6.5 6.5 0 0 0 0 9.2M16.6 7.4a6.5 6.5 0 0 1 0 9.2" stroke="#01d2b2" stroke-width="2" stroke-linecap="round"/><path d="M4.2 4.2a11 11 0 0 0 0 15.6M19.8 4.2a11 11 0 0 1 0 15.6" stroke="#01d2b2" stroke-width="2" stroke-linecap="round" opacity=".45"/></svg>';

/** Video and audio through the HTML5 media element. Audio shows a quiet title screen. */
export class MediaRenderer implements Renderer {
  private el!: HTMLMediaElement;
  private ctx!: RenderContext;
  private state: PlaybackState = "loading";
  private error: string | null = null;
  private lastTick = 0;

  constructor(private readonly kind: "video" | "audio") {}

  async open(file: ResolvedFile, ctx: RenderContext) {
    this.ctx = ctx;
    if (this.kind === "video") {
      const v = document.createElement("video");
      v.className = "fill";
      v.playsInline = true;
      this.el = v;
      ctx.stage.append(v);
    } else {
      const wrap = document.createElement("div");
      wrap.className = "screen audio-screen";
      wrap.innerHTML = `<div class="brand">${BRAND_MARK}Resonance</div><div class="screen-title"></div>`;
      wrap.querySelector(".screen-title")!.textContent = file.name.replace(/\.[^.]+$/, "");
      ctx.stage.append(wrap);
      this.el = document.createElement("audio");
      wrap.append(this.el);
    }
    this.el.preload = "auto";
    const on = (ev: string, fn: () => void) => this.el.addEventListener(ev, fn);
    on("playing", () => this.set("playing"));
    on("pause", () => {
      if (this.state !== "stopped" && this.state !== "ended") this.set("paused");
    });
    on("ended", () => this.set("ended"));
    on("volumechange", () => ctx.onChange());
    on("timeupdate", () => {
      if (Date.now() - this.lastTick > 500) {
        this.lastTick = Date.now();
        ctx.onChange();
      }
    });
    on("error", () => {
      this.error = "The media file could not be played";
      this.set("error");
    });

    this.el.src = file.url;
    await new Promise<void>((resolve, reject) => {
      this.el.addEventListener("loadedmetadata", () => resolve(), { once: true });
      this.el.addEventListener("error", () => reject(new Error(`Cannot play "${file.name}" (unsupported codec or damaged file)`)), { once: true });
    });
    this.set(ctx.autoplay ? "loading" : "paused");
    if (ctx.autoplay) await this.play();
  }

  private set(s: PlaybackState) {
    this.state = s;
    this.ctx.onChange();
  }

  private async play() {
    try {
      await this.el.play();
    } catch (err) {
      if ((err as DOMException).name === "NotAllowedError") {
        this.ctx.onNeedsInteraction();
        this.set("paused");
        throw new Error("The browser blocked playback with sound — click the display window once, then press Play again");
      }
      throw err;
    }
  }

  async command(cmd: Command) {
    switch (cmd.type) {
      case "PLAY":
      case "RESUME":
        if (this.state === "ended") this.el.currentTime = 0;
        return this.play();
      case "PAUSE":
        this.el.pause();
        return;
      case "STOP":
        this.state = "stopped";
        this.el.pause();
        this.el.currentTime = 0;
        return this.ctx.onChange();
      case "SEEK": {
        const d = this.el.duration;
        if (Number.isFinite(d) && cmd.position > d) throw new Error(`Position is beyond the end (${Math.floor(d)} s)`);
        this.el.currentTime = cmd.position;
        if (this.state === "ended") this.state = "paused";
        return this.ctx.onChange();
      }
      case "NEXT":
      case "PREVIOUS": {
        const d = this.el.duration || 0;
        const t = this.el.currentTime + (cmd.type === "NEXT" ? SKIP_SECONDS : -SKIP_SECONDS);
        this.el.currentTime = Math.max(0, Math.min(d, t));
        return this.ctx.onChange();
      }
      case "SET_VOLUME":
        this.el.volume = cmd.volume;
        return;
      default:
        throw new Unsupported(this.kind, cmd.type);
    }
  }

  status(): RendererStatus {
    const d = this.el?.duration;
    return {
      ...baseStatus(),
      playback: this.state,
      position: this.el ? Math.round(this.el.currentTime * 10) / 10 : null,
      duration: Number.isFinite(d) ? Math.round(d * 10) / 10 : null,
      volume: this.el ? this.el.volume : null,
      error: this.error,
    };
  }

  suspend() {
    if (this.kind === "video") this.el?.pause();
    // Audio keeps playing under the holding screen (e.g. walk-in music).
  }

  close() {
    if (!this.el) return;
    this.el.pause();
    this.el.removeAttribute("src");
    this.el.load();
    (this.kind === "video" ? this.el : this.el.parentElement)?.remove();
  }
}
