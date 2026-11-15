import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { SCREEN_FITS, type ScreenFit } from "@resonance/shared";

/**
 * Per-screen settings chosen by the operator (label, fit mode), kept across
 * restarts in `<dataDir>/.receiver/screens.json`, keyed by screen id (the
 * operating system's display id, stable while the same screen is connected).
 */
export interface ScreenSetting {
  label?: string;
  fit?: ScreenFit;
}

export class ScreenSettings {
  private data: Record<string, ScreenSetting> = {};
  private constructor(private readonly file: string) {}

  static async open(dataDir: string): Promise<ScreenSettings> {
    const s = new ScreenSettings(path.join(dataDir, ".receiver", "screens.json"));
    try {
      const raw = JSON.parse(await readFile(s.file, "utf8")) as Record<string, ScreenSetting>;
      for (const [id, v] of Object.entries(raw)) {
        s.data[id] = {
          ...(typeof v.label === "string" ? { label: v.label.slice(0, 60) } : {}),
          ...(SCREEN_FITS.includes(v.fit as ScreenFit) ? { fit: v.fit } : {}),
        };
      }
    } catch {
      /* none yet */
    }
    return s;
  }

  get(id: string): ScreenSetting {
    return this.data[id] ?? {};
  }

  async set(id: string, patch: ScreenSetting): Promise<ScreenSetting> {
    const next = { ...this.get(id), ...patch };
    if (next.label !== undefined && !next.label.trim()) delete next.label;
    this.data[id] = next;
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2));
    await rename(tmp, this.file);
    return next;
  }
}
