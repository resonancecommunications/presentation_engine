/** Display and form helpers. All times are shown in the device's local timezone. */

const pad = (n: number) => String(n).padStart(2, "0");

export function toLocalInput(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** datetime-local value -> ISO string (or null when empty). */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function fmtTime(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function fmtDate(value: string | number | Date): string {
  return new Date(value).toLocaleDateString([], { weekday: "short", year: "numeric", month: "short", day: "numeric" });
}

export function fmtDateTime(value: string | number | Date): string {
  return `${fmtDate(value)} ${fmtTime(value)}`;
}

/** Signed minutes: "+5 min", "−3 min", "on time". */
export function fmtDelta(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return "";
  if (minutes === 0) return "on time";
  return minutes > 0 ? `+${minutes} min` : `−${Math.abs(minutes)} min`;
}

export function fmtDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function fmtBytes(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
