import { currentFit } from "../fit";
import * as pdfjs from "pdfjs-dist";
import type { Command, ResolvedFile } from "@resonance/shared";
import { baseStatus, Unsupported, type RenderContext, type Renderer, type RendererStatus } from "./types";

pdfjs.GlobalWorkerOptions.workerSrc = "/assets/pdf.worker.min.mjs";

/** PDF.js renderer: fit-to-screen pages, zoom, page navigation. Fully offline. */
export class PdfRenderer implements Renderer {
  private doc!: pdfjs.PDFDocumentProxy;
  private loading: pdfjs.PDFDocumentLoadingTask | null = null;
  private ctx!: RenderContext;
  private canvas!: HTMLCanvasElement;
  private page = 1;
  private zoom: number | "fit" = "fit";
  private renderTask: pdfjs.RenderTask | null = null;
  private onResize = () => void this.render();

  async open(file: ResolvedFile, ctx: RenderContext) {
    this.ctx = ctx;
    try {
      this.loading = pdfjs.getDocument({ url: file.url });
      this.doc = await this.loading.promise;
    } catch {
      throw new Error(`Cannot open PDF "${file.name}" (damaged or password-protected)`);
    }
    const wrap = document.createElement("div");
    wrap.className = "pdf-wrap";
    this.canvas = document.createElement("canvas");
    wrap.append(this.canvas);
    ctx.stage.append(wrap);
    window.addEventListener("resize", this.onResize);
    await this.render();
  }

  private async render() {
    const page = await this.doc.getPage(this.page);
    const stage = this.ctx.stage.getBoundingClientRect();
    const base = page.getViewport({ scale: 1 });
    const mode = currentFit();
    const sx = stage.width / base.width;
    const sy = stage.height / base.height;
    const fit = mode === "cover" ? Math.max(sx, sy) : Math.min(sx, sy);
    const scale = fit * (this.zoom === "fit" ? 1 : this.zoom);
    const dpr = window.devicePixelRatio || 1;
    const viewport = page.getViewport({ scale: scale * dpr });
    this.renderTask?.cancel();
    this.canvas.width = Math.floor(viewport.width);
    this.canvas.height = Math.floor(viewport.height);
    this.canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    this.canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
    if (mode === "stretch" && this.zoom === "fit") {
      this.canvas.style.width = `${Math.floor(stage.width)}px`;
      this.canvas.style.height = `${Math.floor(stage.height)}px`;
    }
    this.renderTask = page.render({ canvas: this.canvas, viewport });
    try {
      await this.renderTask.promise;
    } catch (err) {
      if ((err as Error).name !== "RenderingCancelledException") throw err;
    }
    this.ctx.onChange();
  }

  async command(cmd: Command) {
    const n = this.doc.numPages;
    switch (cmd.type) {
      case "NEXT":
        if (this.page >= n) throw new Error("Already on the last page");
        this.page++;
        return this.render();
      case "PREVIOUS":
        if (this.page <= 1) throw new Error("Already on the first page");
        this.page--;
        return this.render();
      case "SEEK": {
        const p = Math.round(cmd.position);
        if (p < 1 || p > n) throw new Error(`Page ${cmd.position} does not exist (1–${n})`);
        this.page = p;
        return this.render();
      }
      case "SET_ZOOM":
        this.zoom = cmd.zoom;
        return this.render();
      default:
        throw new Unsupported("PDF documents", cmd.type);
    }
  }

  status(): RendererStatus {
    return { ...baseStatus(), page: this.page, pageCount: this.doc?.numPages ?? null, zoom: this.zoom };
  }

  suspend() {}

  close() {
    window.removeEventListener("resize", this.onResize);
    this.renderTask?.cancel();
    this.canvas?.parentElement?.remove();
    void this.loading?.destroy();
  }
}
