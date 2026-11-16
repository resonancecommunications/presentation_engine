import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { WebSocketServer } from "ws";
import QRCode from "qrcode";
import { SCREEN_FITS } from "@resonance/shared";
import { z } from "zod";
import type { Hub } from "./hub.ts";
import type { LocalStore } from "../localStore.ts";
import { AttemptLimiter, type PairingStore } from "./pairing.ts";
import { resolveLocalFile, resolveTransition, sendFile } from "./localFiles.ts";
import { isLoopback } from "./net.ts";
import { contentTypeFor, injectHelper } from "./webPackages.ts";
import type { VerifyResult } from "../sync.ts";
import type { DiscoveredPlatform } from "./discovery.ts";
import type { JoinResult } from "@resonance/shared";

/**
 * Receiver HTTP server (venue LAN):
 *   GET  /control            tablet / operator control app
 *   GET  /display            fullscreen viewer (this computer only)
 *   GET  /assets/<file>      bundled web assets
 *   POST /api/pair           { pin, name } -> { token }
 *   GET  /api/state          controller token
 *   GET  /api/operator       PIN + LAN URLs, controller token from this computer only
 *   GET  /api/events/:id     local event (items + files + local status), controller token
 *   POST /api/events/:id/verify  full local readiness verification (hashes files), controller token
 *   POST /api/sync           sync all assigned events now ("Sync now"), controller token
 *   GET  /api/join/discover  events open for joining (local network + built-in platform), operator console only
 *   POST /api/join           join an event with its PIN and connect, operator console only
 *   POST /api/join/leave     leave the joined event (deletes its files), operator console only
 *   GET  /files/:event/:file verified local file, this computer only (the viewer)
 *   GET  /transition/:event  the event's transition video between items, this computer only
 *   GET  /web/:event/:file/… extracted ZIP web package, this computer only
 *   WS   /ws                 control channel
 */

const ASSETS: Record<string, string> = {
  "display.js": "text/javascript; charset=utf-8",
  "control.js": "text/javascript; charset=utf-8",
  "styles.css": "text/css; charset=utf-8",
  "pdf.worker.min.mjs": "text/javascript; charset=utf-8",
  "pdf.min.mjs": "text/javascript; charset=utf-8",
  "web-helper.js": "text/javascript; charset=utf-8",
};
/** Code-split chunks of the viewer (lazy-loaded renderers). */
const CHUNK = /^chunks\/[A-Za-z0-9_-]+\.js$/;
/** Bundled brand fonts (served locally: the venue network may have no internet). */
const FONT = /^fonts\/[A-Za-z0-9_-]+\.woff2$/;
const UUID = /^[0-9a-f-]{36}$/i;
const pairSchema = z.object({ pin: z.string().regex(/^\d{6}$/), name: z.string().max(80).optional() });
const joinSchema = z.object({
  platformUrl: z.url().max(300),
  eventId: z.uuid(),
  pin: z.string().trim().regex(/^\d{6}$/),
  computerName: z.string().trim().min(1).max(120),
});
const screenPatchSchema = z.object({ label: z.string().max(60).optional(), fit: z.enum(SCREEN_FITS).optional() });

export function createReceiverServer(opts: {
  hub: Hub;
  store: LocalStore;
  pairing: PairingStore;
  webDir: string;
  controlUrls: () => string[];
  /** Full local verification of an event (hashes every file). */
  verify: (eventId: string) => Promise<VerifyResult>;
  /** Manual "Sync now": syncs every assigned event with the platform. */
  syncNow: () => Promise<void>;
  /** Deletes a completed event's local copy (operator console only). */
  purge: (eventId: string) => Promise<void>;
  /** Joining an event from the desktop app (operator console only). */
  join?: {
    discover: (typed: string | null) => Promise<DiscoveredPlatform[]>;
    join: (req: { platformUrl: string; eventId: string; pin: string; computerName: string }) => Promise<JoinResult>;
    computerName: () => string;
    /** Leave the joined event (the platform must confirm; files are then deleted). */
    leave: () => Promise<void>;
  };
}): Server {
  const { hub, store, pairing, webDir } = opts;
  const limiter = new AttemptLimiter(5, 60_000);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  const json = (res: ServerResponse, status: number, data: unknown) =>
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(data));
  const bearer = (req: IncomingMessage) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];

  async function page(res: ServerResponse, name: string) {
    const html = await readFile(path.join(webDir, name));
    res
      .writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        // Viewer embeds uploaded web content in sandboxed iframes served from this origin.
        "content-security-policy":
          "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; font-src 'self' data: blob:; connect-src 'self'; frame-src 'self' http: https:",
        "x-content-type-options": "nosniff",
      })
      .end(html);
  }

  /** PIN, addresses and a QR code per address that pairs a tablet in one tap (works offline). */
  async function operatorInfo() {
    const pin = pairing.pin;
    const controlUrls = opts.controlUrls();
    const qr = await Promise.all(
      controlUrls.map(async (url) => ({
        url,
        svg: await QRCode.toString(`${url}#pin=${pin}`, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#03140f", light: "#ffffff" } }),
      })),
    );
    return { pin, controlUrls, qr };
  }

  async function readBody(req: IncomingMessage, limit = 4096): Promise<unknown> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > limit) throw new Error("body too large");
      chunks.push(c as Buffer);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
  }

  function sendHtml(res: ServerResponse, html: string) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(injectHelper(html));
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://receiver");
      const p = url.pathname;
      if (req.method === "GET" && (p === "/" || p === "/control")) return p === "/" ? res.writeHead(302, { location: "/control" }).end() : page(res, "control.html");
      if (req.method === "GET" && p === "/display") {
        if (!isLoopback(req.socket.remoteAddress)) return res.writeHead(403).end("The display runs on the presentation computer only");
        return page(res, "display.html");
      }
      if (req.method === "GET" && p.startsWith("/assets/")) {
        const name = p.slice("/assets/".length);
        const type = ASSETS[name] ?? (CHUNK.test(name) ? "text/javascript; charset=utf-8" : FONT.test(name) ? "font/woff2" : undefined);
        if (!type) return res.writeHead(404).end();
        return res.writeHead(200, { "content-type": type, "cache-control": "no-cache" }).end(await readFile(path.join(webDir, name)));
      }
      if (req.method === "POST" && p === "/api/pair") {
        const ip = req.socket.remoteAddress ?? "?";
        if (limiter.hit(ip)) return json(res, 429, { error: "Too many attempts. Wait a minute and try again." });
        const body = pairSchema.safeParse(await readBody(req).catch(() => null));
        if (!body.success) return json(res, 400, { error: "Enter the 6-digit PIN shown on the presentation computer" });
        const token = await pairing.pair(body.data.pin, body.data.name ?? "Tablet");
        if (!token) return json(res, 401, { error: "Incorrect PIN" });
        return json(res, 200, { token });
      }
      if (p.startsWith("/api/")) {
        if (!pairing.verify(bearer(req))) return json(res, 401, { error: "Not paired" });
        if (req.method === "GET" && p === "/api/state") return json(res, 200, hub.state);
        if (req.method === "POST" && p === "/api/sync") {
          if (!hub.state.receiver.platformConfigured) {
            return json(res, 409, { error: "This computer is not connected to a platform (offline-only mode)" });
          }
          // Runs in the background; progress is visible in the state (syncing, lastSyncAt, syncError).
          void opts.syncNow();
          return json(res, 202, { started: true });
        }
        // Operator console on this computer: PIN + addresses for pairing tablets.
        if ((req.method === "GET" && p === "/api/operator") || (req.method === "POST" && p === "/api/operator/pin")) {
          if (!isLoopback(req.socket.remoteAddress)) return json(res, 403, { error: "Operator console only" });
          // New PIN: an old photo of the QR code or PIN stops working; paired tablets stay paired.
          if (req.method === "POST") await pairing.regeneratePin();
          return json(res, 200, await operatorInfo());
        }
        // Joining an event: from the desktop app on this computer only, never from a tablet.
        if (opts.join && (p === "/api/join" || p.startsWith("/api/join/"))) {
          if (!isLoopback(req.socket.remoteAddress)) return json(res, 403, { error: "Events can only be joined from the desktop app on the presentation computer" });
          const join = opts.join;
          if (req.method === "GET" && p === "/api/join/discover") {
            const typed = url.searchParams.get("url");
            return json(res, 200, { computerName: join.computerName(), platforms: await join.discover(typed && /^https?:\/\//.test(typed) ? typed : typed ? `http://${typed}` : null) });
          }
          if (req.method === "POST" && p === "/api/join") {
            const body = joinSchema.safeParse(await readBody(req).catch(() => null));
            if (!body.success) return json(res, 400, { error: "Enter the 6-digit PIN" });
            try {
              const r = await join.join(body.data);
              return json(res, 200, { device: r.device, event: r.event });
            } catch (err) {
              const status = (err as { status?: number }).status;
              return json(res, status && status >= 400 && status < 500 ? status : 502, {
                error: status ? (err as Error).message : "The platform could not be reached. Check the network and try again.",
              });
            }
          }
          if (req.method === "POST" && p === "/api/join/leave") {
            try {
              await join.leave();
              return json(res, 200, { left: true });
            } catch (err) {
              const status = (err as { status?: number }).status;
              return json(res, status && status >= 400 && status < 500 ? status : 502, {
                error: status ? (err as Error).message : "The platform could not be reached: leaving an event needs a connection.",
              });
            }
          }
        }
        // Deleting an event's files: from the desktop app on this computer only, never from a tablet.
        const pm = /^\/api\/events\/([^/]+)\/purge$/.exec(p);
        if (req.method === "POST" && pm && UUID.test(pm[1]!)) {
          if (!isLoopback(req.socket.remoteAddress)) return json(res, 403, { error: "Files can only be removed from the desktop app on the presentation computer" });
          try {
            await opts.purge(pm[1]!);
            return json(res, 200, { purged: true });
          } catch (err) {
            return json(res, (err as { status?: number }).status ?? 500, { error: (err as Error).message });
          }
        }
        // Screens (desktop app on this computer): label and fit mode per screen; Identify.
        const sm = /^\/api\/screens\/([^/]+)$/.exec(p);
        if (req.method === "POST" && sm) {
          if (!isLoopback(req.socket.remoteAddress)) return json(res, 403, { error: "Operator console only" });
          if (sm[1] === "identify") {
            hub.identifyScreens();
            return json(res, 200, { ok: true });
          }
          const body = screenPatchSchema.safeParse(await readBody(req).catch(() => null));
          if (!body.success) return json(res, 400, { error: "Invalid screen settings" });
          try {
            return json(res, 200, { screen: await hub.updateScreen(decodeURIComponent(sm[1]!), body.data) });
          } catch (err) {
            return json(res, 404, { error: (err as Error).message });
          }
        }
        const vm = /^\/api\/events\/([^/]+)\/verify$/.exec(p);
        if (req.method === "POST" && vm && UUID.test(vm[1]!)) {
          try {
            return json(res, 200, await opts.verify(vm[1]!));
          } catch (err) {
            return json(res, 404, { error: (err as Error).message });
          }
        }
        const m = /^\/api\/events\/([^/]+)$/.exec(p);
        if (req.method === "GET" && m && UUID.test(m[1]!)) {
          const manifest = await store.readManifest(m[1]!).catch(() => null);
          if (!manifest) return json(res, 404, { error: "Event not stored on this computer" });
          return json(res, 200, manifest);
        }
        return json(res, 404, { error: "Not found" });
      }
      const fm = /^\/files\/([^/]+)\/([^/]+)$/.exec(p);
      if ((req.method === "GET" || req.method === "HEAD") && fm && UUID.test(fm[1]!) && UUID.test(fm[2]!)) {
        if (!isLoopback(req.socket.remoteAddress)) return res.writeHead(403).end();
        try {
          const { path: filePath, file } = await resolveLocalFile(store, fm[1]!, fm[2]!, null);
          if (file.kind !== "file") return res.writeHead(404).end();
          if (file.mimeType === "text/html") return sendHtml(res, await readFile(filePath, "utf8"));
          return sendFile(req, res, filePath, file.mimeType);
        } catch (err) {
          return res.writeHead(404, { "content-type": "text/plain" }).end((err as Error).message);
        }
      }
      const tm = /^\/transition\/([^/]+)$/.exec(p);
      if ((req.method === "GET" || req.method === "HEAD") && tm && UUID.test(tm[1]!)) {
        if (!isLoopback(req.socket.remoteAddress)) return res.writeHead(403).end();
        const t = await resolveTransition(store, tm[1]!);
        if (!t) return res.writeHead(404).end();
        return sendFile(req, res, t.path, t.mimeType);
      }
      const wm = /^\/web\/([^/]+)\/([^/]+)\/(.+)$/.exec(p);
      if ((req.method === "GET" || req.method === "HEAD") && wm && UUID.test(wm[1]!) && UUID.test(wm[2]!)) {
        if (!isLoopback(req.socket.remoteAddress)) return res.writeHead(403).end();
        let rel: string;
        try {
          rel = wm[3]!.split("/").map(decodeURIComponent).join("/");
        } catch {
          return res.writeHead(400).end();
        }
        const manifest = await store.readManifest(wm[1]!).catch(() => null);
        const f = manifest?.files.find((x) => x.fileId === wm[2] && x.mimeType === "application/zip");
        if (!manifest || !f) return res.writeHead(404).end();
        const root = path.resolve(store.packageDir(wm[1]!, f));
        const target = path.resolve(root, rel);
        if (!target.startsWith(root + path.sep) || path.basename(target).startsWith(".resonance")) return res.writeHead(403).end();
        const type = contentTypeFor(target);
        // Packages run in an opaque-origin sandbox; let them fetch their own files.
        res.setHeader("access-control-allow-origin", "*");
        if (type.startsWith("text/html")) {
          const html = await readFile(target, "utf8").catch(() => null);
          return html === null ? res.writeHead(404).end() : sendHtml(res, html);
        }
        return sendFile(req, res, target, type);
      }
      res.writeHead(404).end();
    } catch (err) {
      if (!res.headersSent) res.writeHead(500).end();
      console.error("[receiver] request failed", err);
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://receiver");
    const origin = req.headers.origin;
    // Browsers always send Origin; it must be this receiver (prevents cross-site WebSocket hijacking).
    if (url.pathname !== "/ws" || (origin && new URL(origin).host !== req.headers.host)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => hub.handleConnection(ws, req));
  });

  server.on("close", () => wss.close());
  return server;
}
