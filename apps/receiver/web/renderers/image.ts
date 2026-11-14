import type { Command, ResolvedFile } from "@resonance/shared";
import { baseStatus, Unsupported, type RenderContext, type Renderer, type RendererStatus } from "./types";

/** Fullscreen image with zoom/fit, and a slideshow over the program item's images. */
export class ImageRenderer implements Renderer {
  private ctx!: RenderContext;
  private list: ResolvedFile[] = [];
  private index = 0;
  private img!: HTMLImageElement;
  private zoom: number | "fit" = "fit";
  private timer: number | null = null;
  private intervalMs = 8000;

  async open(file: ResolvedFile, ctx: RenderContext) {
    this.ctx = ctx;
    this.list = ctx.playlist.some((f) => f.fileId === file.fileId) ? ctx.playlist : [file];
    this.index = Math.max(0, this.list.findIndex((f) => f.fileId === file.fileId));
    this.img = document.createElement("img");
    this.img.className = "fill";
    ctx.stage.append(this.img);
    await this.show();
    if (ctx.autoplay && this.list.length > 1) this.startSlideshow();
  }

  private async show() {
    const f = this.list[this.index]!;
    this.img.src = f.url;
    await this.img.decode().catch(() => {
      throw new Error(`Could not display image "${f.name}"`);
    });
    this.applyZoom();
    this.ctx.onChange();
  }

  private applyZoom() {
    this.img.style.transform = this.zoom === "fit" ? "" : `scale(${this.zoom})`;
  }

  private startSlideshow() {
    this.stopSlideshow();
    this.timer = window.setInterval(() => {
      this.index = (this.index + 1) % this.list.length;
      void this.show();
    }, this.intervalMs);
    this.ctx.onChange();
  }

  private stopSlideshow() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  async command(cmd: Command) {
    switch (cmd.type) {
      case "NEXT":
      case "PREVIOUS": {
        if (this.list.length < 2) throw new Error("This item has only one image");
        const d = cmd.type === "NEXT" ? 1 : -1;
        this.index = (this.index + d + this.list.length) % this.list.length;
        if (this.timer !== null) this.startSlideshow(); // restart the interval after a manual move
        return this.show();
      }
      case "SEEK": {
        const i = Math.round(cmd.position) - 1;
        if (i < 0 || i >= this.list.length) throw new Error(`Image ${cmd.position} does not exist (1–${this.list.length})`);
        this.index = i;
        return this.show();
      }
      case "PLAY":
      case "RESUME":
        if (this.list.length < 2) throw new Error("A slideshow needs more than one image in the program item");
        if (cmd.type === "PLAY" && cmd.intervalSeconds) this.intervalMs = cmd.intervalSeconds * 1000;
        return this.startSlideshow();
      case "PAUSE":
      case "STOP":
        this.stopSlideshow();
        return this.ctx.onChange();
      case "SET_ZOOM":
        this.zoom = cmd.zoom;
        this.applyZoom();
        return this.ctx.onChange();
      default:
        throw new Unsupported("images", cmd.type);
    }
  }

  status(): RendererStatus {
    return {
      ...baseStatus(),
      page: this.index + 1,
      pageCount: this.list.length,
      playback: this.timer !== null ? "playing" : "paused",
      zoom: this.zoom,
      showing: this.list[this.index],
    };
  }

  suspend() {
    this.stopSlideshow();
  }

  close() {
    this.stopSlideshow();
    this.img?.remove();
  }
}
