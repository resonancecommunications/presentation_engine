"use client";

import { useSyncState } from "@/lib/offline/hooks";
import { fmtTime } from "@/lib/format";

/** Connection and synchronisation state, always visible in the header. */
export function SyncBadge() {
  const s = useSyncState();
  let text: string;
  let cls: string;
  if (!s.online) {
    text = s.pending ? `Offline · ${s.pending} change${s.pending === 1 ? "" : "s"} waiting` : "Offline";
    cls = "s-delayed";
  } else if (s.syncing || s.pending) {
    text = `Syncing ${s.pending || ""}…`.replace("  ", " ");
    cls = "s-ready";
  } else {
    text = s.lastSyncAt ? `All changes saved · ${fmtTime(s.lastSyncAt)}` : "Online";
    cls = "s-completed";
  }
  return (
    <span className={`badge ${cls}`} data-testid="sync-badge" title={s.notices.length ? `${s.notices.length} sync notice(s) — see the event page` : undefined}>
      {text}
      {s.notices.length ? ` · ${s.notices.length} notice${s.notices.length === 1 ? "" : "s"}` : ""}
    </span>
  );
}
