import type { ChecklistArt, ChecklistSection, EventStatus, FileCategory, ItemStatus, SyncStatus, TimelineSummary, TimerState, UserRole } from "@resonance/shared";

/** JSON shapes returned by the API (dates arrive as ISO strings). */

export interface Me {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  /** Set when the user has a photo (Users page). */
  photoUrl?: string | null;
}

export interface UserRow extends Me {
  isActive: boolean;
  createdAt: string;
  photoUrl: string | null;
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
  /** When the current status was set. */
  statusChangedAt?: string | null;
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
  current?: { name: string; category: string; playback: string; page: number | null; pageCount: number | null; fileId?: string } | null;
  holding?: { active: boolean; message: string | null };
  /** Every presentation screen (receivers with several screens; each shows its own content). */
  screens?: {
    id: string;
    number: number;
    label: string;
    connected: boolean;
    holding: { active: boolean; message: string | null };
    /** The transition video between program items is playing. */
    transitioning?: boolean;
    fit: string;
    current: { name: string; category: string; playback: string; page: number | null; pageCount: number | null; fileId?: string } | null;
  }[];
  timer?: TimerState;
  events?: { id: string; title: string; totalFiles: number; syncedFiles: number; ready: boolean; syncedAt: string }[];
  controllers?: number;
  /** Tablets paired with live control (an administrator can unpair them). */
  paired?: PairedController[];
}

export interface PairedController {
  id: string;
  name: string;
  createdAt: string;
  /** The presentation computer's own operator window. */
  operator: boolean;
}

export interface EventDeviceRow extends DeviceRow {
  online: boolean;
  /** Commands from the workspace reach it through the platform relay. */
  relayConnected: boolean;
}

export interface ChecklistRow {
  id: string;
  section: ChecklistSection;
  title: string;
  done: boolean;
  doneAt: string | null;
  doneByName: string | null;
  displayOrder: number;
}

export interface ChecklistTemplateRow {
  id: string;
  name: string;
  description: string;
  items: { section: ChecklistSection; title: string }[];
  /** Built-in illustration (null: picked from the name); an uploaded image wins when set. */
  art: ChecklistArt | null;
  imageUrl: string | null;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface Workspace {
  event: EventRow;
  items: ItemRow[];
  files: FileRow[];
  devices: EventDeviceRow[];
  checklist: ChecklistRow[];
  contacts: ContactRow[];
  timeline: TimelineSummary;
  serverTime: string;
}

/** What a viewer gets for an event (read-only). */
export interface ViewerWorkspace {
  event: EventRow;
  items: ItemRow[];
  contacts: ContactRow[];
  timeline: TimelineSummary;
  serverTime: string;
}

export interface ContactRow {
  id: string;
  name: string;
  role: string;
  organization: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  sortOrder: number;
}

export interface UpdateRow {
  id: string;
  authorId: string | null;
  authorName: string;
  body: string;
  important: boolean;
  createdAt: string;
}

export interface ViewerRow {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  joinedAt: string;
  /** Notifications for this event on/off. */
  notify: boolean;
  /** Devices with notifications turned on (browsers / installed app). */
  devices: { id: string; userAgent: string | null; createdAt: string; lastOkAt: string | null }[];
}

export interface TransitionVideoInfo {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface ActivityRow {
  id: string;
  action: string;
  details: Record<string, unknown> | null;
  createdAt: string;
  userName: string | null;
}
