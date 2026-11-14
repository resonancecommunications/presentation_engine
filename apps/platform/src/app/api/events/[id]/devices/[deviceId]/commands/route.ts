import { relayCommandRequestSchema } from "@resonance/shared";
import { z } from "zod";
import { body, route } from "@/server/http";
import { getRelay } from "@/server/relay";
import { forbidden, invalidState } from "@/server/errors";
import { logActivity } from "@/server/services/activity";
import { listEventDevices } from "@/server/services/devices";
import { getEvent } from "@/server/services/events";

/**
 * Remote presentation control from the workspace, relayed through the platform
 * to an assigned, connected presentation computer. Returns the receiver's ack.
 */
export const POST = route<{ id: string; deviceId: string }>("user", async ({ req, db, params, user }) => {
  const eventId = z.uuid().parse(params.id);
  const deviceId = z.uuid().parse(params.deviceId);
  const event = await getEvent(db, eventId);
  if (event.status === "archived") throw invalidState("Archived events cannot be presented");
  const device = (await listEventDevices(db, eventId)).find((d) => d.id === deviceId && !d.revokedAt);
  if (!device) throw forbidden("This presentation computer is not assigned to the event");
  const { command } = await body(req, relayCommandRequestSchema);
  if (command.type === "OPEN_FILE" && command.eventId !== eventId) throw invalidState("The file belongs to another event");
  const result = await getRelay().sendCommand(deviceId, command);
  if (command.type === "OPEN_FILE" || command.type === "SHOW_HOLDING_SCREEN" || command.type === "RETURN_TO_EVENT") {
    await logActivity(db, eventId, user.id, "presentation.command", {
      device: device.name,
      command: command.type,
      fileId: command.type === "OPEN_FILE" ? command.fileId : undefined,
      ok: result.ok,
    });
  }
  return { ok: result.ok, error: result.error ?? null };
});
