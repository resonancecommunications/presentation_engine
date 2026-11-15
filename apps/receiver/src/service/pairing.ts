import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Controller pairing for the LAN control channel. Works fully offline:
 * the receiver shows a 6-digit PIN (console / operator window); a tablet that
 * enters it receives a long-lived controller token. Only token hashes are
 * stored. Regenerating the PIN does not revoke existing tablets. Tablets
 * cannot unpair themselves: an administrator unpairs them from the platform
 * (relayed here as `revoke(id)`).
 */

interface StoredController {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  /** The presentation computer's own operator window (re-issued at each start). */
  operator?: boolean;
  /** Hash of the browser id, for a browser paired from the platform workspace. */
  browserKey?: string;
}

/** A paired controller as the administrator sees it (no token material). */
export interface ControllerInfo {
  id: string;
  name: string;
  createdAt: string;
  operator: boolean;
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

  /**
   * A browser opened live control from the platform workspace (the platform
   * checked the person's access). Pairing the same browser again replaces its
   * earlier pairing instead of adding another.
   */
  async issueForBrowser(name: string, browserId: string): Promise<string> {
    const browserKey = hash(`browser:${browserId}`);
    this.data.controllers = this.data.controllers.filter((c) => c.browserKey !== browserKey);
    const token = await this.issue(name);
    this.data.controllers.at(-1)!.browserKey = browserKey;
    await this.save();
    return token;
  }

  /** Issues a controller token without a PIN. */
  async issue(name: string, operator = false): Promise<string> {
    const token = `rctl_${randomBytes(32).toString("base64url")}`;
    // The operator window gets a fresh token at every start: keep only the latest.
    if (operator) this.data.controllers = this.data.controllers.filter((c) => !c.operator);
    this.data.controllers.push({
      id: randomUUID(),
      name: name.slice(0, 80) || "Controller",
      tokenHash: hash(token),
      createdAt: new Date().toISOString(),
      ...(operator ? { operator: true } : {}),
    });
    await this.save();
    return token;
  }

  /** Token for the operator console started by the local shell. */
  issueOperator(): Promise<string> {
    return this.issue("Operator console", true);
  }

  /** The controller id a token belongs to, or null. */
  identify(token: string | undefined | null): string | null {
    if (!token || !token.startsWith("rctl_") || token.length > 200) return null;
    const h = hash(token);
    return this.data.controllers.find((c) => c.tokenHash === h)?.id ?? null;
  }

  verify(token: string | undefined | null): boolean {
    return this.identify(token) !== null;
  }

  list(): ControllerInfo[] {
    return this.data.controllers.map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt, operator: c.operator === true }));
  }

  /** Unpairs one controller (administrator, through the platform). False if unknown. */
  async revoke(id: string): Promise<boolean> {
    const before = this.data.controllers.length;
    this.data.controllers = this.data.controllers.filter((c) => c.id !== id);
    if (this.data.controllers.length === before) return false;
    await this.save();
    return true;
  }

  async regeneratePin(): Promise<string> {
    this.data.pin = newPin();
    await this.save();
    return this.data.pin;
  }

  /**
   * Unpairs every tablet (this computer was revoked) and makes a new PIN; the
   * operator console on this computer stays. Returns the unpaired ids.
   */
  async revokeTablets(): Promise<string[]> {
    const gone = this.data.controllers.filter((c) => c.operator !== true).map((c) => c.id);
    this.data.controllers = this.data.controllers.filter((c) => c.operator === true);
    this.data.pin = newPin();
    await this.save();
    return gone;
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
