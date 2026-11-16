import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import webpush from "web-push";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { pushSubscriptions } from "@/db/schema";

/**
 * Web Push (phone / desktop notifications), with VAPID keys from
 * VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT. In development the keys
 * are generated once into the data folder. Without keys in production, push is
 * off and the in-app feed still works.
 */

interface Keys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

let cached: Keys | null | undefined;

function loadKeys(): Keys | null {
  if (cached !== undefined) return cached;
  const subject = process.env.VAPID_SUBJECT ?? "mailto:admin@resonance.local";
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    cached = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY, subject };
  } else if (process.env.NODE_ENV !== "production") {
    const file = path.resolve(/*turbopackIgnore: true*/ process.cwd(), process.env.VAPID_FILE ?? "./data/vapid.json");
    try {
      if (existsSync(file)) cached = { ...(JSON.parse(readFileSync(file, "utf8")) as Omit<Keys, "subject">), subject };
      else {
        const k = webpush.generateVAPIDKeys();
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(k, null, 2), { mode: 0o600 });
        cached = { ...k, subject };
      }
    } catch (err) {
      console.error("[push] could not prepare development keys:", (err as Error).message);
      cached = null;
    }
  } else {
    cached = null;
  }
  return cached;
}

export const pushPublicKey = (): string | null => loadKeys()?.publicKey ?? null;

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  /** Replaces an earlier notification with the same tag. */
  tag?: string;
}

type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type Sender = (sub: Subscription, payload: string) => Promise<{ statusCode: number }>;

const defaultSender: Sender = async (sub, payload) => {
  const keys = loadKeys();
  if (!keys) return { statusCode: 0 };
  try {
    return await webpush.sendNotification(sub, payload, { vapidDetails: keys, TTL: 60 * 60, urgency: "high" });
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode ?? 0;
    return { statusCode };
  }
};
let sender: Sender = defaultSender;

/** Tests replace the network call. */
export function setPushSender(fn: Sender | null): void {
  sender = fn ?? defaultSender;
}

export async function saveSubscription(db: Db, userId: string, sub: Subscription, userAgent: string | null) {
  await db
    .insert(pushSubscriptions)
    .values({ userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent } });
}

export async function deleteSubscription(db: Db, userId: string, endpoint: string) {
  const rows = await db.select({ id: pushSubscriptions.id, userId: pushSubscriptions.userId }).from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  for (const r of rows) if (r.userId === userId) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, r.id));
}

/** Sends to every subscription of these people; gone subscriptions (404 / 410) are removed. */
export async function pushToUsers(db: Db, userIds: string[], payload: PushPayload): Promise<{ sent: number; removed: number }> {
  if (!userIds.length || (sender === defaultSender && !loadKeys())) return { sent: 0, removed: 0 };
  const subs = await db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.userId, userIds));
  const body = JSON.stringify(payload);
  let sent = 0;
  let removed = 0;
  await Promise.all(
    subs.map(async (s) => {
      const { statusCode } = await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body);
      if (statusCode === 404 || statusCode === 410) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
        removed++;
      } else if (statusCode >= 200 && statusCode < 300) {
        sent++;
        await db.update(pushSubscriptions).set({ lastOkAt: new Date() }).where(eq(pushSubscriptions.id, s.id));
      }
    }),
  );
  return { sent, removed };
}
