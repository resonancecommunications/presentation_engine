"use client";

import { MoreHorizontal, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** Resonance signal mark: a source with two resonance rings, in brand teal. */
export function Mark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="2.6" fill="#01d2b2" />
      <path d="M7.4 7.4a6.5 6.5 0 0 0 0 9.2M16.6 7.4a6.5 6.5 0 0 1 0 9.2" stroke="#01d2b2" strokeWidth="2" strokeLinecap="round" />
      <path d="M4.2 4.2a11 11 0 0 0 0 15.6M19.8 4.2a11 11 0 0 1 0 15.6" stroke="#01d2b2" strokeWidth="2" strokeLinecap="round" opacity=".45" />
    </svg>
  );
}

export function Wordmark({ sub = "Event Operations", href }: { sub?: string; href?: string }) {
  const body = (
    <>
      <span className="wordmark-mark">
        <Mark />
      </span>
      <span>
        Resonance
        <small>{sub}</small>
      </span>
    </>
  );
  return href ? (
    <a href={href} className="wordmark">
      {body}
    </a>
  ) : (
    <span className="wordmark">{body}</span>
  );
}

// ------------------------------------------------------------ overflow menu

export interface MenuItem {
  label: string;
  icon?: React.ReactNode;
  onSelect?: () => void;
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Draws a separator before this item. */
  separated?: boolean;
}

export function Menu({
  items,
  label = "More actions",
  trigger,
  triggerClass = "btn-ghost btn-sm btn-icon",
}: {
  items: (MenuItem | false | null | undefined)[];
  label?: string;
  /** Button content (default: the ••• icon). */
  trigger?: React.ReactNode;
  triggerClass?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // The popup is positioned against the viewport (fixed), so scrolling tables
  // and cards with overflow never clip it.
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open) return setPos(null);
    /** Places the popup under (or above) the button, inside the window. False when the button is off screen. */
    const place = () => {
      const b = button.current?.getBoundingClientRect();
      const m = menu.current;
      if (!b || !m) return false;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (b.bottom < 0 || b.top > vh) return false;
      const below = vh - b.bottom - 12;
      const above = b.top - 12;
      const up = m.scrollHeight > below && above > below;
      const maxHeight = Math.max(120, up ? above : below);
      const height = Math.min(m.scrollHeight, maxHeight);
      const width = m.offsetWidth;
      // Open towards the middle of the screen: from the button's left edge on the left half, its right edge otherwise.
      const left = Math.min(Math.max(8, b.left + b.width / 2 < vw / 2 ? b.left : b.right - width), vw - width - 8);
      setPos({ position: "fixed", left, right: "auto", top: up ? b.top - 6 - height : b.bottom + 6, maxHeight, overflowY: "auto" });
      return true;
    };
    place();
    // Follow the button when the page or a container scrolls, or the window resizes; close once it is scrolled off screen.
    let frame = 0;
    const follow = (e: Event) => {
      if (e.target instanceof Node && menu.current?.contains(e.target)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Scrolled away: close. A resize only moves it (the button may be briefly off screen).
        if (!place() && e.type === "scroll") setOpen(false);
      });
    };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const list = items.filter((i): i is MenuItem => !!i);
  return (
    <div className="menu-wrap" ref={ref}>
      <button ref={button} type="button" className={triggerClass} aria-label={trigger ? undefined : label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {trigger ?? <MoreHorizontal />}
      </button>
      {open && (
        <div ref={menu} className="menu" role="menu" style={pos ?? { position: "fixed", top: 0, left: 0, right: "auto", visibility: "hidden" }}>
          {list.map((i) => [
            i.separated ? <hr key={`${i.label}-sep`} /> : null,
            i.href ? (
              <a key={i.label} role="menuitem" href={i.href} className={i.danger ? "danger" : ""} onClick={() => setOpen(false)}>
                {i.icon}
                {i.label}
              </a>
            ) : (
              <button
                key={i.label}
                type="button"
                role="menuitem"
                className={i.danger ? "danger" : ""}
                disabled={i.disabled}
                onClick={() => {
                  setOpen(false);
                  i.onSelect?.();
                }}
              >
                {i.icon}
                {i.label}
              </button>
            ),
          ])}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------ dialogs (replace confirm() / prompt())

interface DialogRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
  /** When set, the dialog asks for a value (returned on confirm). */
  input?: { label: string; value?: string; type?: string; placeholder?: string };
  resolve: (value: string | null) => void;
}

let showDialog: ((r: DialogRequest) => void) | null = null;

/** Asks for confirmation. Resolves true when confirmed. */
export function confirmDialog(opts: Omit<DialogRequest, "resolve" | "input">): Promise<boolean> {
  return new Promise((resolve) => {
    if (!showDialog) return resolve(window.confirm(opts.message ?? opts.title));
    showDialog({ ...opts, resolve: (v) => resolve(v !== null) });
  });
}

/** Asks for a value. Resolves the trimmed text, or null when cancelled. */
export function promptDialog(opts: Omit<DialogRequest, "resolve">): Promise<string | null> {
  return new Promise((resolve) => {
    if (!showDialog) return resolve(window.prompt(opts.message ?? opts.title, opts.input?.value ?? "")?.trim() ?? null);
    showDialog({ ...opts, resolve: (v) => resolve(v === null ? null : v.trim() || null) });
  });
}

/** Mount once (in the app shell). */
export function DialogHost() {
  const [req, setReq] = useState<DialogRequest | null>(null);
  const [value, setValue] = useState("");
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    showDialog = (r) => {
      setValue(r.input?.value ?? "");
      setReq(r);
    };
    return () => {
      showDialog = null;
    };
  }, []);
  useEffect(() => {
    if (req && !ref.current?.open) ref.current?.showModal();
  }, [req]);

  const finish = (result: string | null) => {
    ref.current?.close();
    req?.resolve(result);
    setReq(null);
  };

  return (
    <dialog ref={ref} className="dialog" onCancel={(e) => (e.preventDefault(), finish(null))}>
      {req && (
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            finish(req.input ? value : "");
          }}
        >
          <div className="dialog-body">
            <h3>{req.title}</h3>
            {req.message && <p className="text-2">{req.message}</p>}
            {req.input && (
              <label>
                {req.input.label}
                <input autoFocus type={req.input.type ?? "text"} required value={value} placeholder={req.input.placeholder} onChange={(e) => setValue(e.target.value)} />
              </label>
            )}
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn-ghost" onClick={() => finish(null)}>
              Cancel
            </button>
            <button type="submit" className={req.danger ? "btn-danger-solid" : "btn-primary"} autoFocus={!req.input}>
              {req.confirmLabel ?? "OK"}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}

/** Page title block used at the top of each admin page. */
/** Two-letter initials for avatars. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

/** A person's photo, or their initials when they have none. */
export function Avatar({ name, photoUrl, size }: { name: string; photoUrl?: string | null; size?: number }) {
  const style = size ? { width: size, height: size, fontSize: Math.max(11, Math.round(size / 3)) } : undefined;
  return photoUrl ? (
    // eslint-disable-next-line @next/next/no-img-element -- small authenticated images, not worth next/image
    <img className="avatar avatar-photo" src={photoUrl} alt="" style={style} />
  ) : (
    <span className="avatar" style={style} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/** A panel that slides in from the right (a modal <dialog>); content mounts only while open. */
export function Drawer({ open, onClose, title, children, testId }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; testId?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !ref.current?.open) ref.current?.showModal();
    if (!open && ref.current?.open) ref.current.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="drawer"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-label={title}
      data-testid={testId}
    >
      {open && (
        <div className="drawer-panel">
          <div className="drawer-head">
            <h2>{title}</h2>
            <button type="button" className="btn-ghost btn-icon btn-sm" aria-label="Close" onClick={onClose}>
              <X />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
