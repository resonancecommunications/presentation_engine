import { fitElement } from "../fit";
import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from "@aiden0z/pptx-renderer";
import type { Command, ResolvedFile } from "@resonance/shared";
import { baseStatus, Unsupported, type RenderContext, type Renderer, type RendererStatus } from "./types";

const SUPPORTED_MIME = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
]);

/**
 * PowerPoint (.pptx / .ppsx) rendered in the browser as HTML/SVG, one slide at
 * a time, fit to the screen. Animations and transitions are not played.
 * External media links are blocked (offline-safe); embedded media renders.
 */
export class PresentationRenderer implements Renderer {
  private viewer: PptxViewer | null = null;
  private ctx!: RenderContext;
  private wrap!: HTMLDivElement;
  private zoom: number | "fit" = "fit";

  async open(file: ResolvedFile, ctx: RenderContext) {
    if (!SUPPORTED_MIME.has(file.mimeType)) {
      throw new Error(`"${file.name}" is not a .pptx file — save it as PowerPoint (.pptx) and upload it as a new version`);
    }
    this.ctx = ctx;
    const res = await fetch(file.url);
    if (!res.ok) throw new Error(`Cannot load "${file.name}"`);
    const data = await res.arrayBuffer();
    this.wrap = document.createElement("div");
    this.wrap.className = "pptx-wrap";
    ctx.stage.append(this.wrap);
    try {
      this.viewer = await PptxViewer.open(data, this.wrap, {
        renderMode: "slide",
        fitMode: "contain",
        zipLimits: RECOMMENDED_ZIP_LIMITS,
        externalMedia: "block",
        pdfjs: { moduleUrl: "/assets/pdf.min.mjs", workerUrl: "/assets/pdf.worker.min.mjs" },
        onSlideChange: () => ctx.onChange(),
      });
    } catch (err) {
      this.wrap.remove();
      throw new Error(`Cannot open presentation "${file.name}": ${(err as Error).message}`);
    }
    if (this.viewer.slideCount === 0) throw new Error(`"${file.name}" has no slides`);
    this.applyFit();
    window.addEventListener("resize", this.onResize);
    ctx.onChange();
  }

  private async go(index: number) {
    await this.viewer!.renderSlide(index);
    this.applyFit();
    this.ctx.onChange();
  }

  /** Cover / stretch for screens whose shape differs from the slides (the slide is rendered "contain"). */
  private applyFit() {
    fitElement(this.wrap.firstElementChild, this.ctx.stage);
  }

  private onResize = () => this.applyFit();

  async command(cmd: Command) {
    const v = this.viewer!;
    const i = v.currentSlideIndex;
    switch (cmd.type) {
      case "NEXT":
        if (i >= v.slideCount - 1) throw new Error("Already on the last slide");
        return this.go(i + 1);
      case "PREVIOUS":
        if (i <= 0) throw new Error("Already on the first slide");
        return this.go(i - 1);
      case "SEEK": {
        const n = Math.round(cmd.position);
        if (n < 1 || n > v.slideCount) throw new Error(`Slide ${cmd.position} does not exist (1–${v.slideCount})`);
        return this.go(n - 1);
      }
      case "SET_ZOOM":
        this.zoom = cmd.zoom;
        this.wrap.style.transform = cmd.zoom === "fit" ? "" : `scale(${cmd.zoom})`;
        return this.ctx.onChange();
      default:
        throw new Unsupported("presentations", cmd.type);
    }
  }

  status(): RendererStatus {
    return {
      ...baseStatus(),
      page: this.viewer ? this.viewer.currentSlideIndex + 1 : null,
      pageCount: this.viewer?.slideCount ?? null,
      zoom: this.zoom,
    };
  }

  suspend() {}

  close() {
    window.removeEventListener("resize", this.onResize);
    this.viewer?.destroy();
    this.viewer = null;
    this.wrap?.remove();
  }
}
