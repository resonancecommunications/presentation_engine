/**
 * Offline / recovery check in a real browser (installed Chrome) against a
 * running production build: the coordinator loses connectivity mid-event,
 * keeps working, reloads, a colleague edits the same remark online, and the
 * connection returns. Verifies nothing is lost and times are truthful.
 *
 *   BASE=http://localhost:3100 EMAIL=… PASSWORD=… SHOTS=/tmp/shots tsx scripts/offline-check.ts
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type APIRequestContext, type Page } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3000";
const EMAIL = process.env.EMAIL!;
const PASSWORD = process.env.PASSWORD!;
const SHOTS = process.env.SHOTS;
const CHROME =
  process.env.CHROME_PATH ??
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "/usr/bin/google-chrome"].find((p) => existsSync(p));
if (!CHROME) throw new Error("Chrome not found (set CHROME_PATH)");
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const step = (s: string) => console.log(`ok  ${s}`);
const fail = (s: string): never => {
  throw new Error(s);
};
const shot = async (p: Page, name: string) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }));

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  // ---- a colleague's online session (API) to set up data and make a conflicting edit
  const colleague = await browser.newContext({ baseURL: BASE });
  const api: APIRequestContext = colleague.request;
  const login = await api.post("/api/auth/login", { data: { email: EMAIL, password: PASSWORD } });
  if (!login.ok()) fail(`login failed ${login.status()}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = async (r: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<any> => {
    if (!r.ok()) fail(`${r.url()} → ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const now = Date.now();
  const event = (
    await json(await api.post("/api/events", { data: { title: `Offline check ${new Date().toLocaleTimeString()}`, startsAt: new Date(now - 30 * 60000).toISOString(), endsAt: new Date(now + 3 * 3600000).toISOString() } }))
  ).event;
  for (const [title, offset, dur] of [["Opening", -30, 15], ["Keynote", -15, 30]] as const) {
    await json(await api.post(`/api/events/${event.id}/items`, { data: { title, plannedStart: new Date(now + offset * 60000).toISOString(), durationMinutes: dur } }));
  }
  await json(await api.post(`/api/events/${event.id}/checklist/defaults`));
  for (const status of ["in_preparation", "ready"]) await json(await api.post(`/api/events/${event.id}/status`, { data: { status } }));
  step(`event ${event.id} prepared (Ready, 2 items, checklist)`);

  // ---- the coordinator's tablet
  const tablet = await browser.newContext({ viewport: { width: 1180, height: 900 } });
  const page = await tablet.newPage();
  page.on("pageerror", (e) => console.error("[page error]", e.message));
  await page.goto(`${BASE}/login?next=/events/${event.id}`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.getByRole("button", { name: /Start: Opening/ }).waitFor();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload(); // now served through the service worker, which caches the page
  await page.getByRole("button", { name: /Start: Opening/ }).waitFor();
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) fail("service worker not controlling the page");
  step("workspace opened online; service worker installed and controlling");

  // ---- connection lost
  await tablet.setOffline(true);
  await page.getByTestId("sync-badge").filter({ hasText: "Offline" }).waitFor();
  await page.reload();
  await page.getByTestId("offline-banner").waitFor();
  await page.getByRole("button", { name: /Start: Opening/ }).waitFor();
  step("offline: page reloads from the device and shows the saved workspace");

  const tapTime = Date.now();
  await page.getByRole("button", { name: /Start: Opening/ }).click();
  await page.locator(".card", { hasText: "NOW" }).getByRole("heading", { name: "Opening" }).waitFor();
  await page.getByTestId("sync-badge").filter({ hasText: "Offline · 1 change waiting" }).waitFor();
  step("offline: Start → Opening running at once (1 change waiting)");

  await page.getByLabel("Remarks", { exact: true }).fill("Offline: lectern mic weak");
  await page.getByRole("button", { name: "Save Remarks" }).click();
  await page.getByTestId("sync-badge").filter({ hasText: "2 changes waiting" }).waitFor();
  await page.getByRole("tab", { name: /Checklist/ }).click();
  await page.locator(".check-row input[type=checkbox]").first().check();
  await page.getByTestId("sync-badge").filter({ hasText: "3 changes waiting" }).waitFor();
  step("offline: remark saved and checklist item ticked (3 changes waiting)");

  await page.reload();
  await page.getByTestId("sync-badge").filter({ hasText: "3 changes waiting" }).waitFor();
  await page.getByRole("tab", { name: "Live" }).click();
  await page.locator(".card", { hasText: "NOW" }).getByRole("heading", { name: "Opening" }).waitFor();
  await shot(page, "offline-live");
  step("offline: reload keeps all 3 changes (stored on the device)");

  // ---- meanwhile, the colleague edits the same remark online
  const ws = await json(await api.get(`/api/events/${event.id}`));
  const opening = ws.items.find((i: { title: string }) => i.title === "Opening");
  await json(await api.patch(`/api/events/${event.id}/items/${opening.id}`, { data: { remarks: "Abel: check slide order", version: opening.version } }));
  step("colleague edited the same remark online (conflict)");

  // ---- connection back
  await new Promise((r) => setTimeout(r, 3000));
  const reconnectAt = Date.now();
  await tablet.setOffline(false);
  await page.getByTestId("sync-badge").filter({ hasText: "All changes saved" }).waitFor({ timeout: 30_000 });
  await page.getByText(/Merged:/).waitFor({ timeout: 15_000 });
  await shot(page, "after-sync");
  step("reconnected: all changes synced; merge notice shown");

  // ---- verify on the server
  const after = await json(await api.get(`/api/events/${event.id}`));
  const o = after.items.find((i: { title: string }) => i.title === "Opening");
  if (o.status !== "in_progress") fail(`Opening status ${o.status}`);
  const started = Date.parse(o.actualStart);
  if (Math.abs(started - tapTime) > 3000) fail(`actualStart ${o.actualStart} is not the offline tap time`);
  if (started > reconnectAt - 2000) fail("actualStart looks like the sync time");
  if (!o.remarks.includes("Abel: check slide order") || !o.remarks.includes("Offline: lectern mic weak")) fail(`remarks lost: ${o.remarks}`);
  if (!after.checklist[0].done) fail("checklist tick lost");
  if (after.event.status !== "live" || Math.abs(Date.parse(after.event.wentLiveAt) - tapTime) > 3000) fail("event did not go live at the tap time");
  step("server: start time = offline tap time, both remarks kept, tick applied, event Live from the tap time");
  console.log("OFFLINE CHECK PASSED");
} finally {
  await browser.close();
}
process.exit(0);
