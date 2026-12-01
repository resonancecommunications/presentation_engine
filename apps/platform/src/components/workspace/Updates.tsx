"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BellOff, Megaphone, Send, Trash2, X } from "lucide-react";
import { isStaff } from "@resonance/shared";
import { useMe } from "@/components/AppShell";
import { confirmDialog } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { fmtDateTime, fmtTime } from "@/lib/format";
import type { UpdateRow } from "@/lib/types";

/**
 * Event updates: a feed everyone on the event reads and posts to (viewers
 * included). New posts arrive with a poll; the latest important update shows
 * as a banner on every tab until dismissed on this device. Push notifications
 * reach phones and computers that turned them on.
 */

const POLL_MS = 10_000;

const storage = {
  get(k: string) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};

/** The feed, kept fresh, with the unread count and the important banner for this device. */
export function useEventUpdates(eventId: string, active: boolean) {
  const [updates, setUpdates] = useState<UpdateRow[] | null>(null);
  const readKey = `resonance.updatesRead.${eventId}`;
  const dismissKey = `resonance.updateDismissed.${eventId}`;
  const [lastRead, setLastRead] = useState<string>(() => storage.get(readKey) ?? "");
  const [dismissed, setDismissed] = useState<string>(() => storage.get(dismissKey) ?? "");

  const load = useCallback(async () => {
    try {
      setUpdates((await api<{ updates: UpdateRow[] }>(`/api/events/${eventId}/updates`)).updates);
    } catch {
      /* offline: keep what we have */
    }
  }, [eventId]);

  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // Reading the Updates tab marks everything read.
  const newest = updates?.[0]?.createdAt ?? "";
  useEffect(() => {
    if (active && newest && newest > lastRead) {
      setLastRead(newest);
      storage.set(readKey, newest);
    }
  }, [active, newest, lastRead, readKey]);

  const unread = updates ? updates.filter((u) => u.createdAt > lastRead).length : 0;
  const important = updates?.find((u) => u.important) ?? null;
  const banner = important && important.id !== dismissed ? important : null;
  const dismiss = (id: string) => {
    setDismissed(id);
    storage.set(dismissKey, id);
  };
  // First visit on this device: only posts from now on count as unread (no badge for history).
  useEffect(() => {
    if (updates && !storage.get(readKey)) {
      const mark = updates[0]?.createdAt ?? new Date(0).toISOString();
      storage.set(readKey, mark);
      setLastRead(mark);
    }
  }, [updates, readKey]);

  return { updates, unread, banner, dismiss, reload: load, setUpdates };
}

export function ImportantBanner({ update, onOpen, onDismiss }: { update: UpdateRow; onOpen: () => void; onDismiss: () => void }) {
  return (
    <div className="alert alert-warn update-banner" role="status" data-testid="important-update">
      <Megaphone />
      <span className="alert-body">
        <strong>{update.authorName}:</strong> {update.body} <span className="muted small">· {fmtTime(update.createdAt)}</span>
      </span>
      <button className="btn-sm" onClick={onOpen}>
        Updates
      </button>
      <button className="btn-sm btn-ghost btn-icon" aria-label="Dismiss" onClick={onDismiss}>
        <X />
      </button>
    </div>
  );
}

export function UpdatesPanel({
  eventId,
  updates,
  onPosted,
  onError,
}: {
  eventId: string;
  updates: UpdateRow[] | null;
  onPosted: () => Promise<void>;
  onError: (m: string) => void;
}) {
  const me = useMe();
  const staff = me ? isStaff(me.role) : false;
  const [body, setBody] = useState("");
  const [important, setImportant] = useState(false);
  const [busy, setBusy] = useState(false);

  async function post(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      await api(`/api/events/${eventId}/updates`, { method: "POST", body: { body: body.trim(), ...(important ? { important: true } : {}) } });
      setBody("");
      setImportant(false);
      await onPosted();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(u: UpdateRow) {
    if (!(await confirmDialog({ title: "Remove this update?", message: "It disappears for everyone on the event.", confirmLabel: "Remove", danger: true }))) return;
    try {
      await api(`/api/events/${eventId}/updates/${u.id}`, { method: "DELETE" });
      await onPosted();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <div className="stack-lg">
      <form className="card stack" onSubmit={post} data-testid="update-composer">
        <label>
          Post an update for everyone on this event
          <textarea rows={3} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="e.g. Keynote starts 10 minutes late" />
        </label>
        <div className="row">
          {staff && (
            <label className="check-label">
              <input type="checkbox" checked={important} onChange={(e) => setImportant(e.target.checked)} />
              Important (shows a banner to everyone)
            </label>
          )}
          <span className="grow" />
          <span className="muted small">{body.length}/1000</span>
          <button className="btn-primary" type="submit" disabled={busy || !body.trim()}>
            <Send />
            {busy ? "Posting…" : "Post"}
          </button>
        </div>
      </form>

      <NotifySwitch eventId={eventId} onError={onError} />

      {updates === null ? (
        <div className="skeleton" style={{ height: 120 }} />
      ) : updates.length === 0 ? (
        <div className="card empty">
          <Megaphone />
          <strong>No updates yet</strong>
          <span>Updates posted here reach everyone on the event, with a notification on devices that turned them on.</span>
        </div>
      ) : (
        <div className="stack" data-testid="update-feed">
          {updates.map((u) => (
            <article key={u.id} className={`card update ${u.important ? "is-important" : ""}`}>
              <div className="row">
                <span className="avatar small">{u.authorName.slice(0, 1).toUpperCase()}</span>
                <strong>{u.authorName}</strong>
                {u.important && <span className="badge badge-warn">Important</span>}
                <span className="muted small grow">{fmtDateTime(u.createdAt)}</span>
                {(u.authorId === me?.id || staff) && (
                  <button className="btn-sm btn-ghost btn-icon" aria-label="Remove Update" onClick={() => void remove(u)}>
                    <Trash2 />
                  </button>
                )}
              </div>
              <p className="update-body">{u.body}</p>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

const urlBase64ToUint8Array = (base64: string) => {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/**
 * Notifications for this event on this device: asks for permission, registers
 * the service worker and subscribes to Web Push; the per-event preference is
 * kept on the platform.
 */
function NotifySwitch({ eventId, onError }: { eventId: string; onError: (m: string) => void }) {
  const [eventOn, setEventOn] = useState<boolean | null>(null);
  const [deviceOn, setDeviceOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const supported = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const ios = typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(navigator.userAgent);
  const standalone = typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    api<{ notify: boolean }>(`/api/events/${eventId}/notify`)
      .then((r) => mounted.current && setEventOn(r.notify))
      .catch(() => {});
    if (supported && Notification.permission === "granted") {
      navigator.serviceWorker.getRegistration().then(async (reg) => {
        const sub = await reg?.pushManager.getSubscription();
        if (mounted.current) setDeviceOn(!!sub);
      });
    }
    return () => {
      mounted.current = false;
    };
  }, [eventId, supported]);

  async function turnOn() {
    setBusy(true);
    try {
      const { publicKey } = await api<{ publicKey: string | null }>("/api/push/key");
      if (!publicKey) throw new Error("Notifications are not set up on this platform yet. Updates still appear here.");
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this site. Allow them in the browser's settings.");
      const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register("/sw.js"));
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));
      const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      await api("/api/push/subscriptions", { method: "POST", body: { endpoint: json.endpoint, keys: json.keys } });
      await api(`/api/events/${eventId}/notify`, { method: "PUT", body: { notify: true } });
      setDeviceOn(true);
      setEventOn(true);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function setEvent(on: boolean) {
    setBusy(true);
    try {
      setEventOn((await api<{ notify: boolean }>(`/api/events/${eventId}/notify`, { method: "PUT", body: { notify: on } })).notify);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!supported) {
    return (
      <p className="muted small">
        {ios && !standalone
          ? "To get notifications on iPhone or iPad, add this app to the Home Screen (Share → Add to Home Screen), then open it from there."
          : "This browser cannot show notifications. Updates still appear here."}
      </p>
    );
  }
  const on = deviceOn && eventOn;
  return (
    <div className="row notify-row" data-testid="notify-switch">
      {on ? <Bell /> : <BellOff />}
      <span className="grow small">{on ? "Notifications for this event are on for this device." : "Get a notification on this device when someone posts."}</span>
      {!deviceOn ? (
        <button className="btn-sm" disabled={busy} onClick={() => void turnOn()}>
          Notify Me on This Device
        </button>
      ) : (
        <button className="btn-sm btn-ghost" disabled={busy || eventOn === null} onClick={() => void setEvent(!eventOn)}>
          {eventOn ? "Turn Off for This Event" : "Turn On for This Event"}
        </button>
      )}
    </div>
  );
}
