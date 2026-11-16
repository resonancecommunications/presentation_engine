import {
  LINK_MIME,
  type ReadinessCheck,
  type ReadinessLevel,
  type ReadinessReport,
  type ReceiverStorage,
} from "@resonance/shared";
import type { Db } from "@/db/client";
import { getEvent } from "./events";
import { listEventDevices } from "./devices";
import { itemFileMap, listFiles } from "./files";
import { getRelay } from "@/server/relay";

/**
 * Pre-event readiness check. Combines platform data (assignments, current file
 * versions, unsupported formats) with what each assigned presentation computer
 * last reported (heartbeat + per-file sync reports).
 *
 * Errors block "ready"; warnings are shown but do not.
 */

const PLAYABLE_PRESENTATIONS = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
]);
const MIN_FREE_BYTES = 2 * 1024 ** 3;

interface ReportedStatus {
  storage?: ReceiverStorage;
  display?: { connected?: boolean; needsInteraction?: boolean; screens?: { primary: boolean; presentation: boolean; label: string }[] | null };
}

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;

export async function computeReadiness(db: Db, eventId: string): Promise<ReadinessReport> {
  await getEvent(db, eventId);
  const [devices, files, links] = await Promise.all([listEventDevices(db, eventId), listFiles(db, eventId), itemFileMap(db, eventId)]);
  const required = new Set([...links.values()].flat());
  const checks: ReadinessCheck[] = [];
  const add = (level: ReadinessLevel, id: string, title: string, detail: string | null = null, extra: Partial<ReadinessCheck> = {}) =>
    checks.push({ id, level, title, detail, ...extra });

  // ---- program & files (independent of devices)
  for (const f of files) {
    const isRequired = required.has(f.id);
    if (f.category === "presentation" && !PLAYABLE_PRESENTATIONS.has(f.current.mimeType)) {
      add(isRequired ? "error" : "warning", `unsupported:${f.id}`, `"${f.displayName}" cannot be displayed`, "Only .pptx/.ppsx presentations are shown. Re-save it as .pptx and upload it as a new version.", { fileId: f.id });
    }
    if (f.current.mimeType === LINK_MIME) {
      add("warning", `link:${f.id}`, `"${f.displayName}" is a live web link`, "It needs internet at the venue during the event.", { fileId: f.id });
    }
  }
  if (files.length === 0) add("warning", "files:none", "No files uploaded for this event");

  // ---- presentation computers
  const active = devices.filter((d) => !d.revokedAt);
  if (active.length === 0) {
    add("error", "devices:none", "No presentation computer assigned", "Open joining in the event's Devices page and join from the desktop app, or assign one there.");
  }
  const relay = getRelay();
  for (const d of active) {
    const name = d.name;
    const status = (d.lastStatus ?? {}) as ReportedStatus;
    const dev = { deviceId: d.id };

    if (d.online) add("ok", `online:${d.id}`, `${name} is connected`, d.lastSeenAt ? `Last seen ${d.lastSeenAt.toISOString()}` : null, dev);
    else add("error", `online:${d.id}`, `${name} is not connected`, d.lastSeenAt ? `Last seen ${d.lastSeenAt.toISOString()}. Start the Resonance Receiver and check its network.` : "It has never connected. Start the Resonance desktop app on it and check its network.", dev);

    // Storage
    const st = status.storage;
    if (!st) add("warning", `storage:${d.id}`, `${name}: storage not reported yet`, null, dev);
    else if (!st.writable) add("error", `storage:${d.id}`, `${name}: local event storage is not writable`, st.dataDir, dev);
    else {
      const missingBytes = files
        .filter((f) => !f.sync.some((s) => s.deviceId === d.id && s.isCurrent && s.status === "synced"))
        .reduce((n, f) => n + f.current.sizeBytes, 0);
      if (st.freeBytes !== null && st.freeBytes < missingBytes) {
        add("error", `storage:${d.id}`, `${name}: not enough free disk space`, `${gb(st.freeBytes)} free, ${gb(missingBytes)} still to download`, dev);
      } else if (st.freeBytes !== null && st.freeBytes < MIN_FREE_BYTES) {
        add("warning", `storage:${d.id}`, `${name}: low disk space`, `${gb(st.freeBytes)} free`, dev);
      } else {
        add("ok", `storage:${d.id}`, `${name}: local storage available`, st.freeBytes !== null ? `${gb(st.freeBytes)} free` : null, dev);
      }
    }

    // Files on this device
    let filesOk = 0;
    for (const f of files) {
      const s = f.sync.find((x) => x.deviceId === d.id);
      const isRequired = required.has(f.id);
      const level: ReadinessLevel = isRequired ? "error" : "warning";
      const ref = { ...dev, fileId: f.id };
      if (!s) add(level, `file:${d.id}:${f.id}`, `${name}: "${f.displayName}" is missing`, isRequired ? "Assigned to a program item." : "Not assigned to a program item.", ref);
      else if (!s.isCurrent) add(level, `file:${d.id}:${f.id}`, `${name}: "${f.displayName}" is outdated`, `Has v${s.version}, current is v${f.currentVersion}.`, ref);
      else if (s.status === "corrupted") add(level, `file:${d.id}:${f.id}`, `${name}: "${f.displayName}" is corrupted`, s.error ?? "Checksum mismatch.", ref);
      else if (s.status !== "synced") add(level, `file:${d.id}:${f.id}`, `${name}: "${f.displayName}" is ${s.status}`, s.error, ref);
      else filesOk++;
    }
    if (files.length) {
      add(filesOk === files.length ? "ok" : "warning", `files:${d.id}`, `${name}: ${filesOk}/${files.length} files present and verified`, null, dev);
    }

    // Viewer & display
    const disp = status.display;
    if (!d.online || !disp) {
      // already reported as offline / unknown
    } else if (!disp.connected) {
      add("error", `viewer:${d.id}`, `${name}: presentation viewer is not running`, "Start the Resonance Receiver desktop app (or open the display page).", dev);
    } else if (disp.needsInteraction) {
      add("warning", `viewer:${d.id}`, `${name}: viewer needs one click to enable sound`, "Click once on the display window.", dev);
    } else {
      add("ok", `viewer:${d.id}`, `${name}: presentation viewer ready`, null, dev);
    }
    if (d.online && disp?.connected) {
      if (!disp.screens) add("warning", `screen:${d.id}`, `${name}: external display unknown`, "Running in browser mode; screen detection needs the desktop app.", dev);
      else if (!disp.screens.some((s) => s.presentation && !s.primary)) add("warning", `screen:${d.id}`, `${name}: no external display detected`, "Connect the projector / LED screen.", dev);
      else add("ok", `screen:${d.id}`, `${name}: presenting on ${disp.screens.find((s) => s.presentation)?.label ?? "external display"}`, null, dev);
    }
    if (d.online && !relay.isConnected(d.id)) {
      add("warning", `relay:${d.id}`, `${name}: remote control from the platform unavailable`, "Live control on the venue network still works.", dev);
    }
  }

  const counts = { ok: 0, warning: 0, error: 0 } as Record<ReadinessLevel, number>;
  for (const c of checks) counts[c.level]++;
  const order: Record<ReadinessLevel, number> = { error: 0, warning: 1, ok: 2 };
  checks.sort((a, b) => order[a.level] - order[b.level]);
  return { ready: counts.error === 0, checkedAt: new Date().toISOString(), counts, checks };
}
