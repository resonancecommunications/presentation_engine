/*
 * Resonance coordinator service worker: makes the app open without a
 * connection. Data is NOT cached here — the app keeps its own snapshots and
 * outbox in IndexedDB so offline changes can be merged and synced.
 *
 *  /_next/static/*  cache-first (content-hashed, immutable)
 *  /api/*           network only (the app handles offline itself)
 *  other GETs       network-first, falling back to the last cached copy
 *                   (pages, route payloads, icons, manifest)
 *
 * It also shows event updates as notifications (Web Push) and opens the
 * event's Updates tab when one is tapped.
 */
const VERSION = "v2";
const STATIC = `resonance-static-${VERSION}`;
const PAGES = `resonance-pages-${VERSION}`;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("resonance-") && key !== STATIC && key !== PAGES) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(STATIC).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(PAGES);
      try {
        const res = await fetch(req);
        if (res.ok && res.type === "basic") cache.put(req, res.clone());
        return res;
      } catch {
        const hit = (await cache.match(req)) || (req.mode === "navigate" ? await cache.match(req, { ignoreSearch: true }) : undefined);
        if (hit) return hit;
        if (req.mode === "navigate") {
          return new Response(
            "<!doctype html><meta name=viewport content='width=device-width'><body style='font:16px system-ui;background:#0f1115;color:#e8eaee;padding:24px'><h1>Offline</h1><p>This page has not been opened on this device yet. Open the event workspace while online so it is available offline.</p><p><a style='color:#4f8cff' href='/events'>Back to events</a></p>",
            { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }
        return Response.error();
      }
    })(),
  );
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Resonance", {
      body: data.body || "",
      tag: data.tag,
      renotify: Boolean(data.tag),
      icon: "/icon.svg",
      badge: "/icon.svg",
      data: { url: data.url || "/events" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/events", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of wins) {
        if (w.url.startsWith(self.location.origin) && "focus" in w) {
          await w.navigate(url).catch(() => {});
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
