import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Controller pairing for the LAN control channel. Works fully offline:
 * the receiver shows a 6-digit PIN (console / operator window); a tablet that
 * enters it receives a long-lived controller token. Only token hashes are
 * stored. Regenerating the PIN does not revoke existing tablets; `revokeAll` does.
 */

interface StoredController {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
}

interface PairingFile {
  pin: string;
  controllers: StoredController[];
}

const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const newPin = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

export class PairingStore {
  private data: PairingFile = { pin: newPin(), controllers: [] };
  private constructor(private readonly file: string) {}

  static async open(dataDir: string): Promise<PairingStore> {
    const store = new PairingStore(path.join(dataDir, ".receiver", "pairing.json"));
    try {
      store.data = JSON.parse(await readFile(store.file, "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      await store.save();
    }
    return store;
  }

  private async save() {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    await rename(tmp, this.file);
  }

  get pin(): string {
    return this.data.pin;
  }

  get controllerCount(): number {
    return this.data.controllers.length;
  }

  /** Exchanges a correct PIN for a controller token; null when the PIN is wrong. */
  async pair(pin: string, name: string): Promise<string | null> {
    const a = Buffer.from(pin.padEnd(6).slice(0, 12));
    const b = Buffer.from(this.data.pin.padEnd(6).slice(0, 12));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return this.issue(name);
  }

  /** Issues a token without a PIN (operator console started by the local shell). */
  async issue(name: string): Promise<string> {
    const token = `rctl_${randomBytes(32).toString("base64url")}`;
    this.data.controllers.push({
      id: randomUUID(),
      name: name.slice(0, 80) || "Controller",
      tokenHash: hash(token),
      createdAt: new Date().toISOString(),
    });
    await this.save();
    return token;
  }

  verify(token: string | undefined | null): boolean {
    if (!token || !token.startsWith("rctl_") || token.length > 200) return false;
    const h = hash(token);
    return this.data.controllers.some((c) => c.tokenHash === h);
  }

  async regeneratePin(): Promise<string> {
    this.data.pin = newPin();
    await this.save();
    return this.data.pin;
  }

  async revokeAll(): Promise<void> {
    this.data.controllers = [];
    this.data.pin = newPin();
    await this.save();
  }
}

/** Fixed-window limiter for PIN attempts (per IP). */
export class AttemptLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}
  hit(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || h.reset <= now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      return false;
    }
    h.n++;
    return h.n > this.limit;
  }
}
