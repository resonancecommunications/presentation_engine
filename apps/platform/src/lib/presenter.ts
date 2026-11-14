"use client";

import type { Command } from "@resonance/shared";
import { api } from "./api";

/** Sends a presentation command through the platform relay; resolves with the receiver's ack. */
export async function presentCommand(eventId: string, deviceId: string, command: Command): Promise<void> {
  const r = await api<{ ok: boolean; error: string | null }>(`/api/events/${eventId}/devices/${deviceId}/commands`, { body: { command } });
  if (!r.ok) throw new Error(r.error ?? "The presentation computer reported an error");
}
