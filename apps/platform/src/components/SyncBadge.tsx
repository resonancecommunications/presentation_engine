"use client";

import { useSyncState } from "@/lib/offline/hooks";
import { fmtTime } from "@/lib/format";

/**
 * Connection and synchronisation state, always visible in the navigation.
 * `testId` keeps the copy in the mobile bar distinct from the sidebar one.
 */
export function SyncBadge({ testId = "sync-badge" }: { testId?: string }) {
  const s = useSyncState();
  let text: string;
  let cls: string;
  if (!s.online) {
    text = s.pending ? `Offline · ${s.pending} change${s.pending === 1 ? "" : "s"} waiting` : "Offline";
    cls = "badge-warn";
  } else if (s.syncing || s.pending) {
    text = `Syncing ${s.pending || ""}…`.replace("  ", " ");
    cls = "badge-info";
  } else {
    text = s.lastSyncAt ? `All changes saved · ${fmtTime(s.lastSyncAt)}` : "Online";
    cls = "badge-ok";
  }
  return (
    <span className={`badge ${cls}`} data-testid={testId} title={s.notices.length ? `${s.notices.length} sync notice(s) — see the event page` : undefined}>
      {text}
      {s.notices.length ? ` · ${s.notices.length} notice${s.notices.length === 1 ? "" : "s"}` : ""}
    </span>
  );
}
