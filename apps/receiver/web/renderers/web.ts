import type { Command, ResolvedFile } from "@resonance/shared";
import { baseStatus, Unsupported, type RenderContext, type Renderer, type RendererStatus } from "./types";

/** Bridge exposed by the desktop shell's preload script (Electron only). */
interface ShellWeb {
  open(url: string): Promise<void>;
  command(action: "next" | "prev" | "home" | "zoom", value?: number): Promise<void>;
  setVisible(visible: boolean): Promise<void>;
  close(): Promise<void>;
}
declare global {
  interface Window {
    resonanceShell?: { web: ShellWeb };
  }
}

/**
 * Web content:
 *  - uploaded HTML and ZIP packages → sandboxed iframe (opaque origin) with
 *    remote navigation through the injected helper (postMessage)
 *  - live links → in the desktop app, a native browser view controlled by the
 *    shell (no framing restrictions, full navigation); in a plain browser, an
 *    iframe (sites that forbid embedding will not show; no remote navigation)
 */
export class WebRenderer implements Renderer {
  private frame: HTMLIFrameElement | null = null;
  private shell: ShellWeb | null = null;
  private ctx!: RenderContext;
  private file!: ResolvedFile;
  private zoom: number | "fit" = "fit";
  private seq = 0;

  async open(file: ResolvedFile, ctx: RenderContext) {
    this.ctx = ctx;
    this.file = file;
    if (file.kind === "link" && window.resonanceShell) {
      this.shell = window.resonanceShell.web;
      await this.shell.open(file.url);
      return ctx.onChange();
    }
    const frame = document.createElement("iframe");
    frame.className = "fill web-frame";
    frame.setAttribute(
      "sandbox",
      // Own-origin storage for real websites; uploaded content stays in an opaque origin.
      file.kind === "link" ? "allow-scripts allow-same-origin allow-forms" : "allow-scripts allow-forms allow-pointer-lock",
    );
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("allow", "autoplay; fullscreen");
    this.frame = frame;
    ctx.stage.append(frame);
    await new Promise<void>((resolve) => {
      frame.addEventListener("load", () => resolve(), { once: true });
      frame.src = file.url;
    });
    ctx.onChange();
  }

  /** Sends a navigation action to the helper inside the frame and waits for its reply. */
  private ask(action: string): Promise<void> {
    const frame = this.frame!;
    const id = `m${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener("message", onMsg);
        reject(new Error("The web page did not respond to navigation"));
      }, 1500);
      const onMsg = (e: MessageEvent) => {
        const d = e.data as { resonance?: number; id?: string; ok?: boolean } | null;
        if (e.source !== frame.contentWindow || d?.resonance !== 1 || d.id !== id) return;
        clearTimeout(timer);
        window.removeEventListener("message", onMsg);
        if (d.ok) resolve();
        else reject(new Error("Unsupported navigation"));
      };
      window.addEventListener("message", onMsg);
      frame.contentWindow?.postMessage({ resonance: 1, id, action }, "*");
    });
  }

  async command(cmd: Command) {
    switch (cmd.type) {
      case "NEXT":
      case "PREVIOUS": {
        const action = cmd.type === "NEXT" ? "next" : "prev";
        if (this.shell) return this.shell.command(action);
        if (this.file.kind === "link") {
          throw new Error("Remote navigation of live websites needs the Resonance desktop app on the presentation computer");
        }
        return this.ask(action);
      }
      case "STOP": // back to the start page
        if (this.shell) return this.shell.command("home");
        this.frame!.src = this.file.url;
        return;
      case "SET_ZOOM": {
        this.zoom = cmd.zoom;
        const z = cmd.zoom === "fit" ? 1 : cmd.zoom;
        if (this.shell) await this.shell.command("zoom", z);
        else {
          this.frame!.style.transform = z === 1 ? "" : `scale(${z})`;
          this.frame!.style.width = `${100 / z}%`;
          this.frame!.style.height = `${100 / z}%`;
        }
        return this.ctx.onChange();
      }
      default:
        throw new Unsupported("web content", cmd.type);
    }
  }

  status(): RendererStatus {
    return { ...baseStatus(), zoom: this.zoom };
  }

  // The shell's browser view sits above the page, so it must hide for the holding screen.
  suspend() {
    void this.shell?.setVisible(false);
  }

  resume() {
    void this.shell?.setVisible(true);
  }

  close() {
    void this.shell?.close();
    this.shell = null;
    this.frame?.remove();
    this.frame = null;
  }
}
