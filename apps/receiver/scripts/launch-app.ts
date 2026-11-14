/**
 * Starts the Electron shell. Clears ELECTRON_RUN_AS_NODE, which terminals
 * inside Electron-based editors (e.g. VS Code) set and which would make the
 * app run as plain Node.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const electronPath = createRequire(import.meta.url)("electron") as unknown as string;
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electronPath, [".", ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
