/**
 * Injected by the receiver into uploaded HTML / ZIP web content. Lets the
 * display drive the page remotely via postMessage (the page runs in an
 * opaque-origin sandbox, so this is the only channel):
 *   next / prev  → ArrowRight / ArrowLeft key (HTML5 slide decks such as
 *                  reveal.js react to these) and scroll one screen
 * Only messages from the parent (the Resonance display) are accepted.
 */
(() => {
  if (window.parent === window) return;
  const key = (k: string, code: number) => {
    const init: KeyboardEventInit & { keyCode: number } = { key: k, code: k, keyCode: code, bubbles: true, cancelable: true };
    const target = (document.activeElement as HTMLElement | null) ?? document.body ?? document.documentElement;
    target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
  };
  const scroll = (dir: 1 | -1) => {
    const el = document.scrollingElement ?? document.documentElement;
    if (el.scrollHeight > window.innerHeight + 4) window.scrollBy({ top: dir * window.innerHeight * 0.85, behavior: "smooth" });
  };
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const d = e.data as { resonance?: number; id?: string; action?: string } | null;
    if (!d || d.resonance !== 1 || typeof d.id !== "string") return;
    let ok = true;
    if (d.action === "next") {
      key("ArrowRight", 39);
      scroll(1);
    } else if (d.action === "prev") {
      key("ArrowLeft", 37);
      scroll(-1);
    } else if (d.action !== "ping") {
      ok = false;
    }
    window.parent.postMessage({ resonance: 1, id: d.id, ok, title: document.title }, "*");
  });
})();
