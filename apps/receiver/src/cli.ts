#!/usr/bin/env -S npx tsx
/**
 * Resonance Presentation Receiver — command line.
 *
 *   configure --url <platform-url> --token <rdev_…> [--data-dir <dir>]
 *   status                    check platform connection + list local events
 *   sync <eventId>            download / verify all event files
 *   verify <eventId> [--report]  offline integrity check (optionally report to platform)
 *   events                    list events stored on this computer
 *   serve [--port 7420]       run the receiver: LAN control server, display, auto-sync
 *   pin [--reset]             show / regenerate the tablet pairing PIN (--reset also unpairs all tablets)
 */
import { defaultConfigPath, defaultDataDir, loadConfig, loadDataDir, saveConfig } from "./config.ts";
import { LocalStore } from "./localStore.ts";
import { PlatformClient } from "./platformClient.ts";
import { reportVerification, syncEvent, verifyEvent } from "./sync.ts";
import { PairingStore } from "./service/pairing.ts";

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

const fmtBytes = (n: number) => {
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  switch (cmd) {
    case "configure": {
      const url = arg(args, "url");
      const token = arg(args, "token");
      if (!url || !token) throw new Error("Usage: configure --url <platform-url> --token <device-token> [--data-dir <dir>]");
      const config = { platformUrl: url, deviceToken: token, dataDir: arg(args, "data-dir") ?? defaultDataDir() };
      const me = await new PlatformClient(config.platformUrl, config.deviceToken).whoAmI();
      await saveConfig(config);
      console.log(`Configured as device "${me.device.name}". Local storage: ${config.dataDir}`);
      return 0;
    }
    case "status": {
      const config = await loadConfig();
      try {
        const me = await new PlatformClient(config.platformUrl, config.deviceToken).whoAmI();
        console.log(`Platform: connected as "${me.device.name}" (${config.platformUrl})`);
      } catch (err) {
        console.log(`Platform: NOT reachable — ${(err as Error).message}`);
      }
      return printEvents(config.dataDir);
    }
    case "events":
      return printEvents(await loadDataDir());
    case "sync": {
      const eventId = args[0];
      if (!eventId) throw new Error("Usage: sync <eventId>");
      const config = await loadConfig();
      const client = new PlatformClient(config.platformUrl, config.deviceToken);
      let fileBytes = 0;
      let lastPrint = 0;
      const result = await syncEvent(client, new LocalStore(config.dataDir), eventId, {
        onEvent: (e) => {
          if (e.type === "manifest") console.log(`Manifest ${e.revision}: ${e.files} files, ${fmtBytes(e.totalBytes)}`);
          if (e.type === "file-start") {
            fileBytes = e.resumeFrom;
            console.log(`  ↓ ${e.file.displayName} (v${e.file.version}, ${fmtBytes(e.file.sizeBytes)})${e.resumeFrom ? ` resuming at ${fmtBytes(e.resumeFrom)}` : ""}`);
          }
          if (e.type === "file-progress") {
            fileBytes += e.bytes;
            if (Date.now() - lastPrint > 1000 && process.stdout.isTTY) {
              lastPrint = Date.now();
              process.stdout.write(`    ${Math.floor((fileBytes / e.file.sizeBytes) * 100)}%\r`);
            }
          }
          if (e.type === "file-done") {
            const mark = e.status === "synced" ? "✓" : "✗";
            console.log(`  ${mark} ${e.file.displayName}: ${e.action}${e.error ? ` — ${e.error}` : ""}`);
          }
          if (e.type === "cleanup") console.log(`  Removed ${e.removed.length} obsolete file(s)`);
          if (e.type === "report" && !e.ok) console.log(`  (status report not sent: ${e.error})`);
          if (e.type === "transition" && !e.ok) console.log(`  (${e.error}; no transition will play until it downloads)`);
        },
      });
      console.log(
        `Done: ${result.synced}/${result.total} files ready, ${result.downloaded} downloaded (${fmtBytes(result.bytesDownloaded)}), ${result.failed} failed.`,
      );
      return result.failed ? 2 : 0;
    }
    case "verify": {
      const eventId = args[0];
      if (!eventId) throw new Error("Usage: verify <eventId> [--report]");
      const store = new LocalStore(await loadDataDir());
      const r = await verifyEvent(store, eventId);
      console.log(`${r.title} — revision ${r.revision}, last synced ${r.syncedAt}`);
      for (const f of r.files) {
        console.log(`  ${f.status === "synced" ? "✓" : "✗"} ${f.displayName}${f.required ? "" : " (unassigned)"}: ${f.status}${f.error ? ` — ${f.error}` : ""}`);
      }
      console.log(r.ready ? "READY: all required files present and verified." : "NOT READY: required files are missing or corrupted.");
      if (args.includes("--report")) {
        const config = await loadConfig();
        await reportVerification(new PlatformClient(config.platformUrl, config.deviceToken), store, eventId);
        console.log("Reported to platform.");
      }
      return r.ready ? 0 : 2;
    }
    case "serve": {
      const { startReceiver } = await import("./service/index.ts");
      const port = Number(arg(args, "port") ?? 7420);
      let platform: { url: string; token: string; deviceName: string | null; joinedEvent?: { id: string; title: string } | null } | undefined;
      let dataDir: string;
      try {
        const config = await loadConfig();
        const me = await new PlatformClient(config.platformUrl, config.deviceToken).whoAmI().catch(() => null);
        platform = { url: config.platformUrl, token: config.deviceToken, deviceName: me?.device.name ?? null, joinedEvent: config.joinedEvent ?? null };
        dataDir = config.dataDir;
        if (!me) console.log("Platform not reachable — starting in offline mode with local files (will keep retrying).");
      } catch {
        dataDir = await loadDataDir();
        console.log("Not connected to a platform yet — join an event from the operator console (or run configure). Running with local files only.");
      }
      const r = await startReceiver({ dataDir, platform, port, configFile: defaultConfigPath() });
      console.log(`\nResonance receiver ${r.state.receiver.version} running`);
      console.log(`  Display (open fullscreen on the projector): ${r.localUrl}/display`);
      for (const u of r.controlUrls()) console.log(`  Tablet control: ${u}`);
      console.log(`  Pairing PIN: ${r.pairing.pin}`);
      console.log(`  Local storage: ${dataDir}\n`);
      await new Promise<void>((resolve) => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
      });
      await r.close();
      return 0;
    }
    case "pin": {
      const pairing = await PairingStore.open(await loadDataDir());
      if (args.includes("--reset")) {
        await pairing.revokeAll();
        console.log("All tablets unpaired.");
      }
      console.log(`Pairing PIN: ${pairing.pin}`);
      return 0;
    }
    default:
      console.log(
        "Usage: resonance-receiver <configure|status|sync|verify|events|serve|pin>\n" +
          "  configure --url <platform-url> --token <device-token> [--data-dir <dir>]\n" +
          "  status\n  sync <eventId>\n  verify <eventId> [--report]\n  events\n  serve [--port 7420]\n  pin [--reset]",
      );
      return cmd ? 1 : 0;
  }
}

async function printEvents(dataDir: string): Promise<number> {
  const events = await new LocalStore(dataDir).listEvents();
  console.log(`Local events in ${dataDir}:`);
  if (!events.length) console.log("  (none)");
  for (const m of events) {
    const states = Object.values(m.local.files);
    const ok = states.filter((s) => s.status === "synced").length;
    console.log(`  ${m.event.id}  ${m.event.title}  ${m.event.startsAt}  files ${ok}/${m.files.length}  synced ${m.local.syncedAt}`);
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`Error: ${(err as Error).message}`);
    process.exit(1);
  },
);
