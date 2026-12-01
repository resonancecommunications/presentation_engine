"use client";

import { useEffect, useRef, useState } from "react";
import type { ChecklistArt } from "@resonance/shared";
import { BriefcaseBusiness, CalendarDays, GraduationCap, Heart, ListChecks, Music, Presentation, Radio, Rocket, Trophy, type LucideIcon } from "lucide-react";

/** Circular progress (e.g. checklist items done), with the count in the middle. */
export function ProgressRing({ done, total, size = 48 }: { done: number; total: number; size?: number }) {
  const stroke = 5;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const frac = total ? done / total : 0;
  return (
    <div
      className={`progress-ring ${total && done === total ? "complete" : ""}`}
      style={{ width: size, height: size }}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-label={`${done} of ${total} done`}
      data-testid="checklist-progress"
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="track" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} fill="none" />
        <circle
          className="bar"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - frac)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="ring-label">{Math.round(frac * 100)}%</span>
    </div>
  );
}

/**
 * Text that turns into an input when clicked: Enter or clicking away saves,
 * Escape cancels. Used for checklist items (events and templates).
 */
export function InlineEdit({
  value,
  onSave,
  label,
  disabled,
  maxLength = 300,
  className = "",
}: {
  value: string;
  onSave: (next: string) => void | Promise<void>;
  /** Accessible name, e.g. "Edit “Audio levels checked”". */
  label: string;
  disabled?: boolean;
  maxLength?: number;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    }
  }, [editing]);

  if (disabled || !editing) {
    return disabled ? (
      <span className={`inline-edit-text ${className}`}>{value}</span>
    ) : (
      <button
        type="button"
        className={`inline-edit-text is-editable ${className}`}
        aria-label={label}
        title="Click to edit"
        onClick={() => {
          setDraft(value);
          cancelled.current = false;
          setEditing(true);
        }}
      >
        {value}
      </button>
    );
  }

  function commit() {
    setEditing(false);
    if (cancelled.current) return;
    const next = draft.trim();
    if (next && next !== value) void onSave(next);
  }

  return (
    <input
      ref={input}
      className={`inline-edit-input ${className}`}
      aria-label={label}
      value={draft}
      maxLength={maxLength}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          input.current?.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancelled.current = true;
          input.current?.blur();
        }
      }}
    />
  );
}

/** A modal <dialog> opened and closed by `open` (content mounts only while open). */
export function ModalDialog({
  open,
  onClose,
  className = "",
  testId,
  children,
}: {
  open: boolean;
  onClose: () => void;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !ref.current?.open) ref.current?.showModal();
    if (!open && ref.current?.open) ref.current.close();
  }, [open]);
  return (
    <dialog ref={ref} className={`dialog ${className}`} onClose={onClose} data-testid={testId}>
      {open && children}
    </dialog>
  );
}

/** Built-in pictures for checklist templates: a colour wash, rings and an icon per type of event. */
export const ART: Record<ChecklistArt, { label: string; match?: RegExp; icon: LucideIcon; from: string; to: string; ink: string }> = {
  general: { label: "General", match: /general/i, icon: CalendarDays, from: "#dcf6f0", to: "#a6e6d8", ink: "#0b6b5a" },
  conference: { label: "Conference", match: /conference|summit|forum/i, icon: Presentation, from: "#d7f5ee", to: "#9fe3d4", ink: "#0b6b5a" },
  corporate: { label: "Corporate", match: /corporate|meeting|town ?hall|board/i, icon: BriefcaseBusiness, from: "#e3e9f2", to: "#b9c7dc", ink: "#2f4a6e" },
  launch: { label: "Launch", match: /launch|product/i, icon: Rocket, from: "#ece4fb", to: "#c8b5f2", ink: "#5a3aa6" },
  gala: { label: "Gala & Awards", match: /gala|award/i, icon: Trophy, from: "#fbf0d6", to: "#f0d38f", ink: "#8a5f0b" },
  concert: { label: "Concert", match: /concert|show|music|festival/i, icon: Music, from: "#fbe3ef", to: "#f2b3d1", ink: "#9c2d66" },
  hybrid: { label: "Livestream", match: /hybrid|livestream|stream|webinar|online/i, icon: Radio, from: "#dff0fb", to: "#a9d6f3", ink: "#155f8f" },
  wedding: { label: "Wedding", match: /wedding|ceremony|reception/i, icon: Heart, from: "#fde6e4", to: "#f5b8b1", ink: "#a33b30" },
  graduation: { label: "Graduation", match: /graduat|school/i, icon: GraduationCap, from: "#e6f0dc", to: "#bfd9a6", ink: "#3f6b1f" },
  checklist: { label: "Checklist", icon: ListChecks, from: "#dcf6f0", to: "#a6e6d8", ink: "#0b6b5a" },
};

/** The built-in picture a template shows: the chosen one, else one matched from its name. */
export const artFor = (name: string, art?: ChecklistArt | null): ChecklistArt =>
  art ?? ((Object.keys(ART) as ChecklistArt[]).find((k) => k !== "general" && ART[k].match?.test(name)) ?? (/general/i.test(name) ? "general" : "checklist"));

/** A template's picture: its uploaded image, or a built-in illustration (layers drift with the parent's --px/--py). */
export function TemplateArt({ name, art, imageUrl, className = "" }: { name: string; art?: ChecklistArt | null; imageUrl?: string | null; className?: string }) {
  if (imageUrl) {
    return (
      <div className={`template-art has-image ${className}`} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- authenticated upload, not worth next/image */}
        <img className="art-image" src={imageUrl} alt="" />
      </div>
    );
  }
  const a = ART[artFor(name, art)];
  const Icon = a.icon;
  return (
    <div className={`template-art ${className}`} aria-hidden="true" style={{ background: `linear-gradient(135deg, ${a.from}, ${a.to})`, color: a.ink }}>
      {/* back layer: moves a little */}
      <svg className="art-back" viewBox="0 0 320 140" preserveAspectRatio="xMidYMid slice">
        <circle cx="250" cy="70" r="46" fill="none" stroke="currentColor" strokeOpacity="0.16" strokeWidth="2" />
        <circle cx="250" cy="70" r="78" fill="none" stroke="currentColor" strokeOpacity="0.11" strokeWidth="2" />
        <circle cx="250" cy="70" r="112" fill="none" stroke="currentColor" strokeOpacity="0.07" strokeWidth="2" />
        <circle cx="40" cy="128" r="54" fill="#ffffff" fillOpacity="0.28" />
        <circle cx="120" cy="18" r="10" fill="currentColor" fillOpacity="0.12" />
      </svg>
      {/* front layer: moves more */}
      <span className="art-front">
        <Icon strokeWidth={1.6} />
      </span>
    </div>
  );
}
