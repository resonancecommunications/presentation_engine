"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { SyncOp } from "@resonance/shared";
import { syncEngine, type SyncState } from "./sync";

const serverState: SyncState = { online: true, syncing: false, pending: 0, notices: [], lastSyncAt: null, revision: 0 };

export function useSyncState(): SyncState {
  useEffect(() => syncEngine.start(), []);
  return useSyncExternalStore(
    (cb) => syncEngine.subscribe(cb),
    () => syncEngine.state,
    () => serverState,
  );
}

/** Pending ops for an event, re-read whenever the outbox changes. */
export function usePendingOps(eventId: string): SyncOp[] {
  const state = useSyncState();
  const [ops, setOps] = useState<SyncOp[]>([]);
  useEffect(() => {
    let alive = true;
    void syncEngine.pendingOps(eventId).then((o) => alive && setOps(o));
    return () => {
      alive = false;
    };
  }, [eventId, state.pending, state.revision]);
  return ops;
}
