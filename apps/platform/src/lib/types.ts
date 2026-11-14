import type { EventStatus, FileCategory, ItemStatus, SyncStatus, TimelineSummary, UserRole } from "@resonance/shared";

/** JSON shapes returned by the API (dates arrive as ISO strings). */

export interface Me {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface UserRow extends Me {
  isActive: boolean;
  createdAt: string;
}

export interface EventRow {
  id: string;
  title: string;
  description: string | null;
  venue: string | null;
  startsAt: string;
  endsAt: string;
  status: EventStatus;
  coordinatorId: string | null;
  coordinatorName: string | null;
  remarks: string | null;
  wentLiveAt: string | null;
  completedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  itemCount?: number;
}

export interface ItemRow {
  id: string;
  eventId: string;
  title: string;
  description: string | null;
  plannedStart: string;
  durationMinutes: number;
  status: ItemStatus;
  actualStart: string | null;
  actualEnd: string | null;
  remarks: string | null;
  displayOrder: number;
  version: number;
  fileIds: string[];
}

export interface FileVersionRow {
  version: number;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedAt: string;
  uploadedByName: string | null;
}

export interface DeviceSyncRow {
  deviceId: string;
  deviceName: string;
  version: number;
  status: SyncStatus;
  error: string | null;
  reportedAt: string;
  isCurrent: boolean;
}

export interface FileRow {
  id: string;
  eventId: string;
  displayName: string;
  category: FileCategory;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
  current: FileVersionRow;
  itemIds: string[];
  sync: DeviceSyncRow[];
}

export interface DeviceRow {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
  lastIp: string | null;
  revokedAt: string | null;
  controlUrls: string[] | null;
  appVersion: string | null;
  lastStatus: ReceiverStatusSnapshot | null;
}

/** Status snapshot a receiver sends with its heartbeat. */
export interface ReceiverStatusSnapshot {
  display?: { connected: boolean; needsInteraction: boolean; screens: { label: string; primary: boolean; presentation: boolean }[] | null };
  current?: { name: string; category: string; playback: string; page: number | null; pageCount: number | null } | null;
  holding?: { active: boolean; message: string | null };
  events?: { id: string; title: string; totalFiles: number; syncedFiles: number; ready: boolean; syncedAt: string }[];
  controllers?: number;
}

export interface EventDeviceRow extends DeviceRow {
  online: boolean;
}

export interface Workspace {
  event: EventRow;
  items: ItemRow[];
  files: FileRow[];
  devices: EventDeviceRow[];
  timeline: TimelineSummary;
  serverTime: string;
}

export interface ActivityRow {
  id: string;
  action: string;
  details: Record<string, unknown> | null;
  createdAt: string;
  userName: string | null;
}
