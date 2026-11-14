import type { DbOrTx } from "@/db/client";
import { getRelay } from "@/server/relay";
import { listEventDevices } from "./devices";

/**
 * Tells every presentation computer assigned to the event to sync it now,
 * through the relay channel they keep open. Called whenever something in the
 * event manifest changes (files, versions, item ↔ file assignments, program
 * items, event details, assignments), so new material reaches the receivers
 * in seconds instead of at their next periodic sync (every 5 minutes).
 *
 * Best effort: a failure here never fails the change itself. Requests for a
 * disconnected computer wait (one per event) until it reconnects.
 */
export async function notifyReceivers(db: DbOrTx, eventId: string): Promise<void> {
  try {
    const relay = getRelay();
    for (const d of await listEventDevices(db as never, eventId)) {
      if (!d.revokedAt) relay.sendTask(d.id, "sync", eventId);
    }
  } catch (err) {
    console.error("[notify] could not notify receivers", err);
  }
}
