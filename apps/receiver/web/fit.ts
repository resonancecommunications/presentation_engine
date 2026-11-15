import type { ScreenFit } from "@resonance/shared";

/**
 * Fit mode of this screen (set by the operator per screen; see ScreenState):
 *  contain (default): whole content visible, bars where the shape differs
 *  cover:   fills the screen, cropping the edges (LED walls)
 *  stretch: fills the screen, distorting the content
 */
export const currentFit = (): ScreenFit => (document.body.dataset.fit as ScreenFit | undefined) ?? "contain";

/** Scales content that is already fitted inside the stage (a slide) to cover or stretch it. */
export function fitElement(el: Element | null, stage: HTMLElement): void {
  if (!(el instanceof HTMLElement)) return;
  el.style.transform = "";
  const fit = currentFit();
  if (fit === "contain") return;
  const r = el.getBoundingClientRect();
  const s = stage.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const sx = s.width / r.width;
  const sy = s.height / r.height;
  el.style.transformOrigin = "center center";
  el.style.transform = fit === "cover" ? `scale(${Math.max(sx, sy)})` : `scale(${sx}, ${sy})`;
}
