import type { Command, ResolvedFile } from "@resonance/shared";
import { baseStatus, Unsupported, type RenderContext, type Renderer, type RendererStatus } from "./types";

/**
 * Uploaded HTML page in a sandboxed iframe (scripts allowed, but an opaque
 * origin: it cannot reach the receiver's API or storage). ZIP packages and
 * live URLs are Phase 4.
 */
export class WebRenderer implements Renderer {
  private frame!: HTMLIFrameElement;
  private ctx!: RenderContext;
  private zoom: number | "fit" = "fit";

  async open(file: ResolvedFile, ctx: RenderContext) {
    if (file.mimeType === "application/zip") {
      throw new Error("Packaged web content (ZIP) is not supported yet — it arrives with the Phase 4 web renderer");
    }
    this.ctx = ctx;
    this.frame = document.createElement("iframe");
    this.frame.className = "fill web-frame";
    this.frame.setAttribute("sandbox", "allow-scripts allow-forms allow-pointer-lock");
    this.frame.setAttribute("referrerpolicy", "no-referrer");
    ctx.stage.append(this.frame);
    await new Promise<void>((resolve) => {
      this.frame.addEventListener("load", () => resolve(), { once: true });
      this.frame.src = file.url;
    });
    ctx.onChange();
  }

  async command(cmd: Command) {
    if (cmd.type === "SET_ZOOM") {
      this.zoom = cmd.zoom;
      const z = cmd.zoom === "fit" ? 1 : cmd.zoom;
      this.frame.style.transform = z === 1 ? "" : `scale(${z})`;
      this.frame.style.width = `${100 / z}%`;
      this.frame.style.height = `${100 / z}%`;
      return this.ctx.onChange();
    }
    throw new Unsupported("web content", cmd.type);
  }

  status(): RendererStatus {
    return { ...baseStatus(), zoom: this.zoom };
  }

  suspend() {}

  close() {
    this.frame?.remove();
  }
}
