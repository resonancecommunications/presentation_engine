import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

/**
 * Receiver configuration. Resolution order: environment variables, then the
 * config file (RESONANCE_CONFIG or ~/.resonance/receiver.json).
 */

const configSchema = z.object({
  platformUrl: z.url(),
  deviceToken: z.string().startsWith("rdev_"),
  /** Root of local event storage; Events/<eventId>/ lives under it. */
  dataDir: z.string().min(1),
  /** Event joined from the desktop app (shown in the operator console). */
  joinedEvent: z.object({ id: z.string(), title: z.string() }).nullable().optional(),
});
export type ReceiverConfig = z.infer<typeof configSchema>;

export const defaultConfigPath = () =>
  process.env.RESONANCE_CONFIG ?? path.join(os.homedir(), ".resonance", "receiver.json");
export const defaultDataDir = () => path.join(os.homedir(), "Resonance");

export async function readConfigFile(file: string): Promise<Partial<ReceiverConfig>> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Cannot read receiver config ${file}: ${(err as Error).message}`);
  }
}

/** Data directory only (works without platform credentials, for offline commands). */
export async function loadDataDir(file = defaultConfigPath()): Promise<string> {
  return process.env.RESONANCE_DATA_DIR ?? (await readConfigFile(file)).dataDir ?? defaultDataDir();
}

export async function loadConfig(file = defaultConfigPath()): Promise<ReceiverConfig> {
  const fromFile = await readConfigFile(file);
  const merged = {
    platformUrl: process.env.RESONANCE_PLATFORM_URL ?? fromFile.platformUrl,
    deviceToken: process.env.RESONANCE_DEVICE_TOKEN ?? fromFile.deviceToken,
    dataDir: process.env.RESONANCE_DATA_DIR ?? fromFile.dataDir ?? defaultDataDir(),
    joinedEvent: fromFile.joinedEvent ?? null,
  };
  const parsed = configSchema.safeParse(merged);
  if (!parsed.success) {
    throw new Error(
      `Receiver is not configured (${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}). ` +
        `Join an event from the desktop app, or run: resonance-receiver configure --url <platform-url> --token <device-token>`,
    );
  }
  return parsed.data;
}

/**
 * This computer was revoked: forget the platform and its token (keep where
 * local files live). The next launch shows "Join an event".
 */
export async function forgetPlatform(dataDir: string, file = defaultConfigPath()): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ dataDir }, null, 2) + "\n", { mode: 0o600 });
}

export async function saveConfig(config: ReceiverConfig, file = defaultConfigPath()): Promise<void> {
  const valid = configSchema.parse(config);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  // Atomic: the app rewrites it while running (join, leave), so it is never read half-written.
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(valid, null, 2) + "\n", { mode: 0o600 });
  await chmod(tmp, 0o600); // the token is a credential
  await rename(tmp, file);
}
