/**
 * UI end-to-end check of the coordinator workflow in a real browser (installed
 * Chrome), against a running platform, a real receiver service and a headless
 * display page. Saves screenshots for review.
 *
 *   BASE=http://localhost:3100 EMAIL=… PASSWORD=… SHOTS=/tmp/shots tsx scripts/ui-check.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { startReceiver } from "../../receiver/src/service/index.ts";
import { makePdf, makePng, makePptx } from "../../receiver/tests/fixtures.ts";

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
const shot = async (p: Page, name: string) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }));
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
async function until<T>(fn: () => T | Promise<T>, what: string, timeoutMs = 30_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Opens a view of the event from its side nav (phases and their pages, then the event's other views). */
async function openView(p: Page, name: string) {
  const label = name === "Program" ? "Program Schedule" : name === "Presentation" ? "Live" : name;
  return p.getByTestId("event-nav").getByRole("link", { name: new RegExp(`^${label}`) }).first().click();
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport: { width: 1180, height: 900 } }); // landscape tablet
page.on("pageerror", (e) => console.error("[page error]", e.message));
let receiver: Awaited<ReturnType<typeof startReceiver>> | null = null;

try {
  // ---- login
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.getByRole("heading", { name: "Events" }).waitFor();
  step("signed in");

  // A coordinator runs the show (administrators set events up but don't start or complete items).
  const coordEmail = `coordinator-${Date.now().toString(36)}@example.com`;
  const created = await page.evaluate(
    async (b) => (await fetch("/api/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).status,
    { name: "Cora Coordinator", email: coordEmail, password: "coordinator-pass-1", role: "coordinator" },
  );
  if (created !== 201) throw new Error(`could not create the coordinator (${created})`);
  const coordCtx = await browser.newContext({ viewport: { width: 1180, height: 900 } });
  const coord = await coordCtx.newPage();
  await coord.goto(`${BASE}/login`);
  await coord.getByLabel("Email").fill(coordEmail);
  await coord.getByLabel("Password").fill("coordinator-pass-1");
  await coord.getByRole("button", { name: "Sign In" }).click();
  await coord.getByRole("heading", { name: "Events" }).waitFor();

  // ---- create event (started 10 minutes ago, so the timeline is live)
  const title = `UI check ${new Date().toLocaleTimeString()}`;
  await page.getByRole("link", { name: "New Event" }).first().click();
  await page.getByLabel(/^Title/).fill(title);
  await page.getByLabel(/^Starts/).fill(local(new Date(Date.now() - 10 * 60000)));
  await page.getByLabel(/^Ends/).fill(local(new Date(Date.now() + 3 * 3600000)));
  await page.getByLabel("Venue").fill("Main Hall");
  await page.getByRole("button", { name: "Create Event" }).click();
  await page.getByTestId("event-nav").getByText(title).waitFor();
  const eventId = page.url().split("/").pop()!;
  step(`created event ${eventId}`);

  // ---- program items
  await openView(page, "Program");
  // Add item (title bar) opens a dialog
  for (const [name, mins] of [["Opening", "15"], ["Keynote", "30"]] as const) {
    await page.getByTestId("add-item").click();
    const addDialog = page.getByTestId("add-item-dialog");
    await addDialog.getByLabel("Title", { exact: true }).fill(name);
    await addDialog.getByLabel("Minutes").fill(mins);
    await addDialog.getByRole("button", { name: "Add Item" }).click();
    await page.locator(".item-title", { hasText: name }).waitFor();
  }
  step("added program items from the Add item dialog");

  // reorder by dragging Keynote's handle above Opening, then back
  const handleOf = (name: string) => page.locator(".item-slot", { has: page.locator(".item-title", { hasText: name }) }).locator(".drag-handle");
  const order = async () => (await page.locator(".item-slot .item-title").allInnerTexts()).join(",");
  await handleOf("Keynote").dragTo(page.locator(".item-slot", { has: page.locator(".item-title", { hasText: "Opening" }) }), { targetPosition: { x: 200, y: 8 } });
  await until(async () => (await order()) === "Keynote,Opening", "Keynote dragged above Opening");
  await handleOf("Keynote").focus();
  await page.keyboard.press("ArrowDown");
  await until(async () => (await order()) === "Opening,Keynote", "Keynote moved back down with the keyboard");
  step("reordered program items by dragging the handle (and with the keyboard)");

  // ---- files
  await openView(page, "Files");
  await page.locator('input[type="file"][multiple]').setInputFiles([
    { name: "Opening deck.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: makePptx(3) },
    { name: "Agenda.pdf", mimeType: "application/pdf", buffer: makePdf(2) },
  ]);
  await page.locator(".item-title", { hasText: "Opening deck.pptx" }).waitFor();
  await page.locator(".item-title", { hasText: "Agenda.pdf" }).waitFor();
  await shot(page, "1-files");
  step("uploaded .pptx and PDF through the Files tab");

  // ---- add files to items with each item's Add file menu
  await openView(page, "Program");
  for (const [item, file] of [["Opening", "Opening deck.pptx"], ["Keynote", "Agenda.pdf"]] as const) {
    const card = page.locator(".card.item", { has: page.locator(".item-title", { hasText: item }) });
    await card.getByRole("button", { name: /Add File/ }).click();
    await card.getByRole("menuitem", { name: file }).click();
    await card.locator(".chip", { hasText: file }).waitFor();
  }
  step("added files to program items from their Add file menu");

  // ---- the administrator opens joining; the presentation computer joins from the desktop app with the PIN
  const deviceName = `UI check receiver ${Date.now().toString(36)}`;
  await openView(page, "Devices");
  const joinCard = page.getByTestId("join-card");
  await joinCard.getByRole("button", { name: "Open Joining" }).click();
  const pin = (await joinCard.getByTestId("join-pin").innerText()).trim();
  if (!/^\d{6}$/.test(pin)) throw new Error(`unexpected join PIN "${pin}"`);
  await shot(page, "join-admin");
  step("administrator opened joining: the event PIN is shown in the Presentation tab");

  const dataDir = mkdtempSync(path.join(tmpdir(), "resonance-ui-check-"));
  receiver = await startReceiver({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    configFile: path.join(dataDir, "receiver.json"),
    browsePlatforms: async () => [{ url: BASE, name: "UI check platform" }], // stands in for the mDNS announcement
  });
  const operatorConsole = await browser.newPage({ viewport: { width: 1000, height: 820 } });
  await operatorConsole.goto(`${receiver.localUrl}/control#token=${await receiver.pairing.issueOperator()}`);
  await operatorConsole.getByTestId("join-view").getByRole("button", { name: title }).click();
  await operatorConsole.getByLabel("Event PIN").fill(pin);
  await operatorConsole.getByLabel("This computer's name").fill(deviceName);
  await shot(operatorConsole, "join-desktop");
  await operatorConsole.getByRole("button", { name: "Join", exact: true }).click();
  await until(() => receiver!.state.receiver.joinedEvent?.id === eventId, "the computer joined the event");
  await page.reload();
  await openView(page, "Devices");
  await page.locator(".item-title", { hasText: deviceName }).waitFor();
  step("presentation computer joined from the desktop app with the PIN and appears in Devices");
  await operatorConsole.close();

  // ---- headless display
  const display = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await display.goto(`${receiver.localUrl}/display`);
  await until(() => receiver!.state.display.connected, "display connected");
  await until(() => receiver!.state.events.some((e) => e.id === eventId && e.ready), "receiver synced the event", 60_000).catch((err) => {
    console.error("receiver state:", JSON.stringify({ receiver: receiver!.state.receiver, events: receiver!.state.events }, null, 2));
    throw err;
  });
  step("receiver synced the event and the display is connected");

  // ---- a document added after the receiver synced reaches it and the open tablet page within seconds
  const tabletPage = await browser.newPage({ viewport: { width: 820, height: 1180 } });
  await tabletPage.goto(`${receiver.localUrl}/control`);
  await tabletPage.fill('input[inputmode="numeric"]', receiver.pairing.pin);
  await tabletPage.click('button[type="submit"]');
  await tabletPage.getByRole("button", { name: "Agenda.pdf" }).waitFor();
  // uploaded straight from the item's Add file menu (Upload a file…)
  await openView(page, "Program");
  const addedAt = Date.now();
  const keynote = page.locator(".card.item", { has: page.locator(".item-title", { hasText: "Keynote" }) });
  await keynote.getByLabel("Upload a file for Keynote").setInputFiles([{ name: "Late addition.pdf", mimeType: "application/pdf", buffer: makePdf(1) }]);
  await keynote.locator(".chip", { hasText: "Late addition.pdf" }).waitFor();
  await until(() => receiver!.state.events.some((e) => e.id === eventId && e.syncedFiles === 3), "new file on the presentation computer", 20_000);
  // Under the Keynote item on the tablet (not just in "Other event files"): the assignment propagated too.
  await tabletPage
    .locator(".item", { has: tabletPage.locator("strong", { hasText: "Keynote" }) })
    .getByRole("button", { name: "Late addition.pdf" })
    .waitFor({ timeout: 20_000 });
  step(`new document uploaded + assigned → on the presentation computer and under its item on the open tablet page in ${((Date.now() - addedAt) / 1000).toFixed(1)} s`);

  // Manual refresh from the tablet (System view)
  await tabletPage.getByRole("button", { name: "System", exact: true }).click();
  const syncCard = tabletPage.getByTestId("sync-card");
  await syncCard.getByText(/Last synced \d/).waitFor();
  const syncsBefore = receiver.state.receiver.lastSyncAt;
  await syncCard.getByRole("button", { name: /Sync now/ }).click();
  await until(() => receiver!.state.receiver.lastSyncAt !== syncsBefore && !receiver!.state.receiver.syncing, "manual sync finished");
  await syncCard.getByRole("button", { name: /Sync now/ }).waitFor();
  if (SHOTS) await tabletPage.screenshot({ path: path.join(SHOTS, "tablet-sync.png"), fullPage: true });
  step("Sync now on the tablet runs a sync and shows the new 'Last synced' time");
  await tabletPage.close();

  // ---- readiness turns green
  await openView(page, "Presentation");
  await page.getByRole("button", { name: "Re-check" }).click();
  await page.locator(".ready-banner", { hasText: "Ready to start" }).waitFor({ timeout: 30_000 });
  await shot(page, "2-presentation-readiness");
  step("readiness check: Ready to start");

  // ---- live dashboard: start item -> deck shows on the display (relay)
  await openView(page, "Live");
  await page.getByText("Connected", { exact: true }).waitFor({ timeout: 30_000 });
  // The event is still Draft: the dashboard must say so.
  await page.getByTestId("not-ready-warning").getByText("This event is not marked Ready").waitFor();
  step("dashboard warns that the event is not marked Ready");
  // administrators see no Start / Complete; the coordinator does
  if (await page.getByRole("button", { name: /Start: Opening/ }).count()) throw new Error("an administrator should not be able to start items");
  await coord.goto(`${BASE}/events/${eventId}?tab=live`);
  await coord.getByRole("button", { name: /Start: Opening/ }).click();
  await until(() => receiver!.state.current?.category === "presentation" && receiver!.state.current.page === 1, "deck on display");
  await display.locator(".pptx-wrap", { hasText: "Slide 1" }).waitFor();
  step("Start → item running and its deck is on the display (relayed)");

  await page.getByRole("button", { name: "Next", exact: true }).click();
  await until(() => receiver!.state.current?.page === 2, "slide 2");
  await display.locator(".pptx-wrap", { hasText: "Slide 2" }).waitFor();
  await page.locator(".item-title", { hasText: "Opening deck.pptx · 2/3" }).waitFor({ timeout: 15_000 });
  await page.getByTestId("not-ready-warning").getByText("Program items are running, but the event is not Live").waitFor();
  await shot(page, "3-live");
  if (SHOTS) await display.screenshot({ path: path.join(SHOTS, "3-display.png") });
  step("Next turned the slide; dashboard shows 'on screen 2/3'");

  await page.getByPlaceholder("Holding message (optional)").fill("Back in five minutes");
  await page.getByRole("button", { name: "SHOW HOLDING SCREEN" }).click();
  await until(() => receiver!.state.holding.active, "holding on");
  await display.locator("#holding:not(.hidden)").waitFor();
  await page.getByRole("button", { name: "Return to Event" }).click({ timeout: 15_000 });
  await until(() => !receiver!.state.holding.active, "holding off");
  step("holding screen on and off from the dashboard");

  await page.getByRole("button", { name: "10 min", exact: true }).click();
  await until(() => receiver!.state.timer.durationSeconds === 600, "timer 10 min");
  // the stage timer is in the right column (the program list on the left has its own Start buttons)
  await page.locator(".live-grid > .col").nth(1).getByRole("button", { name: "Start", exact: true }).click();
  await until(() => receiver!.state.timer.running, "timer running");
  await page.getByRole("button", { name: "Show on Projector" }).click();
  await until(() => receiver!.state.timer.visible, "timer shown");
  await page.getByRole("button", { name: "bottom left" }).click();
  await until(() => receiver!.state.timer.corner === "bottom-left", "timer corner");
  await display.locator("#timer.pos-bottom-left").waitFor();
  await display.locator("#timer:not(.hidden)").waitFor();
  await page.getByRole("button", { name: "Hide from Projector" }).waitFor({ timeout: 5_000 }); // applied at once, before the next heartbeat
  if (SHOTS) await display.screenshot({ path: path.join(SHOTS, "3-display-timer.png") });
  await shot(page, "3-live-timer");
  await page.getByRole("button", { name: "Hide from Projector" }).click();
  await until(() => !receiver!.state.timer.visible, "timer hidden");
  await display.locator("#timer.hidden").waitFor({ state: "attached" });
  step("stage timer set, started, shown and hidden from the dashboard");

  await coord.getByRole("button", { name: /Complete & Start Next: Keynote/ }).click();
  await until(() => receiver!.state.current?.category === "document", "agenda on display");
  step("Complete & start next → Keynote running, its PDF shown");

  // ---- marking the event Ready removes the warning
  await page.getByTestId("not-ready-warning").getByRole("button", { name: "Open Status" }).click();
  await page.getByTestId("status-panel").waitFor();
  await page.getByRole("button", { name: "Start Preparation" }).click();
  await page.getByTestId("status-panel").locator(".status-flow li.current", { hasText: "In preparation" }).waitFor();
  await page.getByRole("button", { name: "Mark Ready" }).click();
  await page.getByTestId("status-panel").locator(".status-flow li.current", { hasText: "Ready" }).waitFor();
  await shot(page, "4-status");
  await openView(page, "Live");
  await page.getByTestId("run-of-show").waitFor();
  if (await page.getByTestId("not-ready-warning").count()) throw new Error("the not-ready warning is still shown");
  step("Status page: Start preparation, Mark ready; the Live warning is gone");

  // ---- checklist
  await openView(page, "Checklist");
  await page.getByRole("button", { name: "Add Starter Checklist" }).click();
  const picker = page.getByTestId("template-picker");
  await picker.getByRole("radio", { name: /Conference/ }).check();
  await shot(page, "4-checklist-picker");
  await picker.getByRole("button", { name: "Add Checklist" }).click();
  await page.locator(".check-row", { hasText: "Final decks collected from every speaker" }).waitFor();
  // The button becomes Add item once there is a checklist.
  await page.getByTestId("add-checklist-item").waitFor();
  const first = page.locator(".check-row input[type=checkbox]").first();
  await first.check();
  await page.locator(".check-row.done").first().waitFor();
  await page.locator('[data-testid="checklist-progress"][aria-valuenow="1"]').waitFor(); // the ring before the title
  // Add item (dialog), then click its text to edit it.
  await page.getByTestId("add-checklist-item").click();
  const addDialog = page.getByTestId("add-checklist-item-dialog");
  await addDialog.getByLabel("Item").fill("Lectern light checked");
  await addDialog.getByLabel("Section").selectOption("during");
  await addDialog.getByRole("button", { name: "Add Item" }).click();
  await page.getByRole("button", { name: "Edit “Lectern light checked”" }).click();
  await page.getByRole("textbox", { name: "Edit “Lectern light checked”" }).fill("Lectern light and mic checked");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Edit “Lectern light and mic checked”" }).waitFor();
  await shot(page, "4-checklist");
  step("starter checklist chosen by type of event; item ticked (ring), added from Add item and edited by clicking it");

  // ---- Checklists page: duplicate a template, edit the copy, delete it
  const eventUrl = page.url();
  await page.getByRole("link", { name: "Checklists", exact: true }).click();
  await page.getByTestId("checklist-templates").waitFor();
  await shot(page, "4-checklists-page");
  await page.getByRole("button", { name: "Options for Wedding", exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  const editor = page.getByTestId("checklist-template-editor");
  await editor.waitFor();
  const copyName = `Wedding (UI check ${Date.now().toString(36)})`;
  await editor.getByLabel("Type of event").fill(copyName);
  await editor.getByTestId("template-section-during").getByRole("textbox").fill("Cake cutting cue played");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Edit “Speeches timing monitored”" }).click();
  await page.getByRole("textbox", { name: "Edit “Speeches timing monitored”" }).fill("Speeches timing kept");
  await page.keyboard.press("Enter");
  await page.getByTestId("save-checklist").click();
  await page.getByTestId("save-checklist").and(page.locator(":disabled")).waitFor();
  // Change Image: an illustration, then an uploaded picture (applied at once)
  await page.getByTestId("change-image").click();
  await page.getByTestId("image-picker").getByRole("radio", { name: /Concert/ }).click();
  await page.getByTestId("image-picker").waitFor({ state: "hidden" });
  await page.getByTestId("change-image").click();
  await page.getByTestId("image-picker").getByLabel("Upload Image").setInputFiles([{ name: "hall.png", mimeType: "image/png", buffer: makePng(800, 500, [30, 90, 160]) }]);
  await page.getByTestId("template-intro").locator("img.art-image").waitFor();
  await shot(page, "4-checklist-template-image");
  await page.reload();
  await page.getByRole("button", { name: "Edit “Cake cutting cue played”" }).waitFor();
  await page.getByRole("button", { name: "Edit “Speeches timing kept”" }).waitFor();
  await shot(page, "4-checklist-template");
  await page.getByRole("button", { name: "Checklist options" }).click();
  await page.getByRole("menuitem", { name: "Delete Checklist" }).click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByTestId("checklist-templates").waitFor();
  if (await page.locator(".template-card", { hasText: copyName }).count()) throw new Error("the copied checklist was not deleted");
  await page.goto(eventUrl);
  step("Checklists page: a template duplicated, edited (item added and renamed), saved and deleted");

  // ---- event report: notes, a photo, the printable PDF page
  await openView(page, "Report");
  const day = page.getByTestId("report-day").first();
  await day.getByLabel(/Notes for the day/).fill("Opening ran 10 minutes late; keynote on time.");
  await day.getByRole("button", { name: "Save Notes" }).click();
  await day.getByText(/Last saved|Saved/).waitFor();
  await day.locator('input[type="file"]').setInputFiles([{ name: "stage.png", mimeType: "image/png", buffer: makePng(320, 240, [1, 210, 178]) }]);
  await day.getByTestId("report-photo").waitFor();
  await day.getByLabel("Caption").fill("Main stage");
  await day.getByLabel("Caption").press("Enter");
  await shot(page, "5-report");
  const [print] = await Promise.all([page.waitForEvent("popup"), page.getByRole("link", { name: "Download PDF" }).click()]);
  await print.getByRole("heading", { name: title }).waitFor();
  await print.getByText("Opening ran 10 minutes late; keynote on time.").waitFor();
  await print.locator(".report-doc img").first().waitFor();
  if (SHOTS) await print.pdf?.({ path: path.join(SHOTS, "5-report.pdf"), format: "A4" }).catch(() => {});
  if (SHOTS) await print.screenshot({ path: path.join(SHOTS, "5-report-print.png"), fullPage: true });
  await print.close();
  step("report: day notes and a captioned photo saved; printable PDF page shows them");

  // ---- a second screen on the presentation computer, driven from the Live tab
  const display2 = await browser.newPage({ viewport: { width: 1600, height: 450 } });
  await display2.goto(`${receiver.localUrl}/display?screen=side`);
  await until(() => receiver!.state.screens.some((s) => s.id === "side" && s.connected), "second screen connected");
  await receiver.scheduler.heartbeat();
  await openView(page, "Live");
  await page.getByRole("button", { name: /2 · Screen 2/ }).click({ timeout: 15_000 });
  await page.getByRole("button", { name: /Late addition\.pdf/ }).click();
  await until(() => receiver!.state.screens.find((s) => s.id === "side")?.current?.name === "Late addition.pdf", "file on screen 2");
  await display2.locator(".pdf-wrap canvas").waitFor();
  await shot(page, "6-live-two-screens");
  step("second screen: chosen in the Live tab, a file opened on it alone");
  await display2.close();

  // ---- people: a contact with a role, tap-to-call
  await openView(page, "People");
  await page.getByRole("button", { name: "Add Contact" }).click();
  const contactForm = page.getByTestId("contact-form");
  await contactForm.getByLabel("Name").fill("Sam Stage");
  await contactForm.getByLabel("Role at the event").fill("Stage manager");
  await contactForm.getByLabel("Phone").fill("+251 911 000 000");
  await contactForm.getByRole("button", { name: "Add Contact" }).click();
  await page.getByTestId("contacts").getByRole("link", { name: /\+251 911 000 000/ }).waitFor();
  step("People: contact added with role and a tap-to-call number");

  // ---- viewers join by QR code (the link the code encodes), sign up, land on the event read-only
  // The invite is in the Viewers section of the Devices page (administrators).
  await openView(page, "Devices");
  await page.getByTestId("viewers").getByRole("button", { name: "Invite Viewers" }).click();
  await page.getByTestId("viewer-qr").locator("svg").waitFor();
  const inviteLink = (await page.getByTestId("viewer-link").innerText()).trim();
  if (!inviteLink.includes("/v/")) throw new Error(`unexpected invite link ${inviteLink}`);
  await shot(page, "7-devices-viewer-qr");
  step("administrator opened the viewer invite on the Devices page: QR code and link shown");

  const viewerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } }); // a phone, signed out
  const viewer = await viewerCtx.newPage();
  viewer.on("pageerror", (e) => console.error("[viewer page error]", e.message));
  await viewer.goto(inviteLink);
  await viewer.getByRole("heading", { name: title }).waitFor();
  await viewer.getByLabel("Your name").fill("Vera Viewer");
  await viewer.getByLabel("Email").fill(`viewer-${Date.now().toString(36)}@example.com`);
  await viewer.getByLabel("Choose a password").fill("viewer-password-1");
  await viewer.getByRole("button", { name: "Create Account and Join" }).click();
  await viewer.getByTestId("viewer-event").waitFor();
  const viewerTabs = await viewer.getByRole("tab").allInnerTexts();
  if (viewerTabs.length !== 3 || !/Program/.test(viewerTabs[0]!) || !/People/.test(viewerTabs[1]!) || !/Updates/.test(viewerTabs[2]!)) throw new Error(`viewer tabs: ${viewerTabs.join(", ")}`);
  await viewer.getByRole("tab", { name: /People/ }).click();
  await viewer.getByText("Sam Stage").waitFor();
  await shot(viewer, "8-viewer-people");
  step("viewer scanned the code, signed up and sees Program, People and Updates only");

  // ---- updates: the viewer posts; the coordinator sees it with an unread badge; an important update shows a banner
  await viewer.getByRole("tab", { name: /Updates/ }).click();
  await viewer.getByTestId("update-composer").getByRole("textbox").fill("Doors are open, queue at entrance B");
  await viewer.getByRole("button", { name: "Post" }).click();
  await viewer.getByTestId("update-feed").getByText("Doors are open").waitFor();
  await page.getByTestId("event-nav").getByRole("link", { name: /Updates\s*1/ }).waitFor({ timeout: 20_000 });
  step("viewer posted an update; the coordinator's Updates tab shows 1 unread");
  await openView(page, "Updates");
  await page.getByText("Doors are open, queue at entrance B").waitFor();
  await page.getByTestId("update-composer").getByRole("textbox").fill("Keynote moved to 10:30");
  await page.getByLabel(/Important/).check();
  await page.getByRole("button", { name: "Post" }).click();
  await viewer.getByRole("tab", { name: /Program/ }).click();
  await viewer.getByTestId("important-update").getByText("Keynote moved to 10:30").waitFor({ timeout: 20_000 });
  await shot(viewer, "9-viewer-important-banner");
  step("important update from the coordinator shows as a banner on the viewer's phone");
  await viewerCtx.close();

  // ---- transition video: the event's own, uploaded on Files, reaches the presentation computer
  await openView(page, "Files");
  const tcard = page.getByTestId("transition-card");
  const toggle = tcard.getByRole("checkbox");
  if (await toggle.isChecked()) throw new Error("transitions should be off before a video is uploaded");
  if (await tcard.getByTestId("transition-video").count()) throw new Error("nothing should show while transitions are off");
  if (SHOTS) await tcard.screenshot({ path: path.join(SHOTS, "transition-off.png") });
  await toggle.check(); // on: the upload card appears
  await tcard.getByText("Upload the Transition Video").waitFor();
  if (SHOTS) await tcard.screenshot({ path: path.join(SHOTS, "transition-upload.png") });
  const sting = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(2048, 3)]);
  await tcard.getByTestId("transition-video").locator('input[type="file"]').setInputFiles({ name: "sting.mp4", mimeType: "video/mp4", buffer: sting });
  await tcard.getByText("sting.mp4").waitFor();
  await page.reload();
  await page.getByTestId("transition-card").getByText("sting.mp4").waitFor(); // still on after a reload (saved as custom)
  if (SHOTS) await page.getByTestId("transition-card").screenshot({ path: path.join(SHOTS, "transition-on.png") });
  await until(() => existsSync(path.join(dataDir, "Events", eventId, "_transition")) && readdirSync(path.join(dataDir, "Events", eventId, "_transition")).some((n) => n.endsWith(".mp4")), "transition video synced to the presentation computer", 60_000);
  // the filter shows one kind of file
  const filter = page.getByTestId("file-filter");
  const fileList = page.locator(".file-list").last();
  await filter.getByRole("button", { name: /^Document/ }).click();
  const docCount = await fileList.locator("> *").count();
  await filter.getByRole("button", { name: /^All/ }).click();
  if (docCount < 1 || docCount >= (await fileList.locator("> *").count())) throw new Error("the Document filter did not narrow the list");
  step("transition switched on and its video uploaded on Files; the presentation computer downloaded it; the file filter narrows the list");

  // ---- Devices tab (administrators): the computer, the tablet paired with it, the viewer
  await receiver.scheduler.heartbeat(); // fresh list of paired tablets
  await page.reload();
  await openView(page, "Devices");
  await page.getByTestId("event-device").filter({ hasText: deviceName }).waitFor();
  await page.getByTestId("event-controller").first().waitFor();
  await page.getByTestId("event-viewer").filter({ hasText: "Vera Viewer" }).waitFor();
  await shot(page, "10-devices-tab");
  step("Devices tab lists the presentation computer, its paired controllers and the viewer");

  // ---- staff remove the presentation computer from the event: it deletes the files and asks to join again
  await page.getByTestId("remove-device").click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Remove" }).click();
  await until(() => receiver!.state.receiver.joinedEvent === null && receiver!.state.receiver.assignedEvents === 0, "the computer noticed it was removed", 30_000);
  await until(() => !existsSync(path.join(dataDir, "Events", eventId)), "the event's files were deleted from the computer", 30_000);
  step("Remove from event in the Devices tab: the computer deleted the event's files and shows Join an event");

  // ---- assigning it again (add-only editor): it downloads the event again
  await page.getByTestId("assign-device").click();
  await page.getByRole("checkbox", { name: deviceName }).check();
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await page.getByTestId("event-device").filter({ hasText: deviceName }).waitFor();
  await until(() => receiver!.state.events.some((e) => e.id === eventId && e.ready), "the computer downloaded the event again", 60_000);
  step("Assign a presentation computer: the computer is back on the event and synced its files");

  // ---- a web link added from a program item (not on Files)
  await openView(page, "Program");
  const opening = page.locator(".card.item", { has: page.locator(".item-title", { hasText: "Opening" }) });
  await opening.getByRole("button", { name: /Add File/ }).click();
  await opening.getByRole("menuitem", { name: "Add Web Link…" }).click();
  const linkDialog = page.locator("dialog[open]");
  await linkDialog.getByLabel("Title").fill("Live poll");
  await linkDialog.getByLabel("Address").fill("https://example.org/poll");
  await linkDialog.getByRole("button", { name: "Add Link" }).click();
  await opening.locator(".chip", { hasText: "Live poll" }).waitFor();
  if (await page.getByRole("button", { name: "Add web link" }).count()) throw new Error("Files should not offer Add web link");
  step("web link added from a program item's Add file menu");

  // ---- item options: delete (confirmed); removing a file asks first
  await openView(page, "Program");
  await page.getByTestId("add-item").click();
  await page.getByTestId("add-item-dialog").getByLabel("Title", { exact: true }).fill("Spare slot");
  await page.getByTestId("add-item-dialog").getByRole("button", { name: "Add Item" }).click();
  const spare = page.locator(".card.item", { has: page.locator(".item-title", { hasText: "Spare slot" }) });
  await spare.waitFor();
  // Edit from the options menu; Cancel closes the editor.
  await spare.getByRole("button", { name: "Options for Spare slot" }).click();
  await spare.getByRole("menuitem", { name: "Edit Item" }).click();
  await spare.locator("form.editor").getByRole("button", { name: "Cancel" }).click();
  await spare.locator("form.editor").waitFor({ state: "detached" });
  await spare.getByRole("button", { name: "Options for Spare slot" }).click();
  await spare.getByRole("menuitem", { name: "Delete Program Item" }).click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Delete Item" }).click();
  await spare.waitFor({ state: "detached" });
  const openingCard = page.locator(".card.item", { has: page.locator(".item-title", { hasText: "Opening" }) });
  await openingCard.getByRole("button", { name: "Remove Live poll from Opening" }).click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Cancel" }).click();
  await openingCard.locator(".chip", { hasText: "Live poll" }).waitFor();
  step("program item deleted from its options menu; removing a file asks for confirmation");

  // ---- events list: options menu; a draft is deleted from it, other events can't be
  const spareTitle = `Spare draft ${Date.now().toString(36)}`;
  await page.goto(`${BASE}/events/new`);
  await page.getByLabel(/^Title/).fill(spareTitle);
  await page.getByLabel(/^Starts/).fill(local(new Date(Date.now() + 24 * 3600000)));
  await page.getByLabel(/^Ends/).fill(local(new Date(Date.now() + 26 * 3600000)));
  await page.getByRole("button", { name: "Create Event" }).click();
  await page.getByTestId("event-nav").getByText(spareTitle).waitFor();
  await page.goto(`${BASE}/events?`);
  const mainRow = page.getByTestId("event-row").filter({ hasText: title });
  await mainRow.getByRole("button", { name: `Options for ${title}` }).click();
  if (!(await mainRow.getByRole("menuitem", { name: /Delete Event/ }).isDisabled())) throw new Error("Delete is offered for an event that isn't a draft");
  await page.keyboard.press("Escape");
  const spareRow = page.getByTestId("event-row").filter({ hasText: spareTitle });
  await spareRow.getByRole("button", { name: `Options for ${spareTitle}` }).click();
  await shot(page, "11-events-options");
  await spareRow.getByRole("menuitem", { name: "Delete Event" }).click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Delete Event" }).click();
  await spareRow.waitFor({ state: "detached" });
  step("events list: a draft deleted from its options menu; Delete is disabled for other events");

  // ---- Users: title bar, Add user (drawer, with a photo), options menu: edit, deactivate, delete
  await page.goto(`${BASE}/admin/users`);
  await page.getByTestId("view-title").getByRole("heading", { name: "Users" }).waitFor();
  await page.getByTestId("add-user").click();
  const userForm = page.getByTestId("user-form");
  const tempEmail = `temp-${Date.now().toString(36)}@example.com`;
  await userForm.getByLabel("Name").fill("Tess Temp");
  await userForm.getByLabel("Email").fill(tempEmail);
  await userForm.getByLabel("Initial password").fill("temporary-pass-1");
  await userForm.getByLabel("Photo").setInputFiles([{ name: "face.png", mimeType: "image/png", buffer: makePng(400, 300, [240, 120, 60]) }]);
  await userForm.locator("img.avatar-photo").waitFor();
  await shot(page, "12-add-user-drawer");
  await userForm.getByRole("button", { name: "Create User" }).click();
  const tempRow = page.getByTestId("user-row").filter({ hasText: tempEmail });
  await tempRow.locator("img.avatar-photo").waitFor();
  await tempRow.getByRole("button", { name: "Options for Tess Temp" }).click();
  await tempRow.getByRole("menuitem", { name: "Edit Details" }).click();
  await userForm.getByLabel("Name").fill("Tess Tempest");
  await userForm.getByRole("button", { name: "Save Changes" }).click();
  const renamed = page.getByTestId("user-row").filter({ hasText: tempEmail }).filter({ hasText: "Tess Tempest" });
  await renamed.waitFor();
  // Update password (drawer): the new password works for signing in.
  await renamed.getByRole("button", { name: "Options for Tess Tempest" }).click();
  await renamed.getByRole("menuitem", { name: "Update Password" }).click();
  const pwForm = page.getByTestId("password-form");
  await pwForm.getByLabel("New password", { exact: true }).fill("brand-new-pass-1");
  await pwForm.getByLabel("Confirm new password").fill("brand-new-pass-2");
  if (!(await pwForm.getByRole("button", { name: "Update Password" }).isDisabled())) throw new Error("mismatched passwords can be submitted");
  await pwForm.getByLabel("Confirm new password").fill("brand-new-pass-1");
  await shot(page, "12-password-drawer");
  await pwForm.getByRole("button", { name: "Update Password" }).click();
  await page.getByText("Tess Tempest's password was updated").waitFor();
  const tessCtx = await browser.newContext();
  const tess = await tessCtx.newPage();
  await tess.goto(`${BASE}/login`);
  await tess.getByLabel("Email").fill(tempEmail);
  await tess.getByLabel("Password").fill("brand-new-pass-1");
  await tess.getByRole("button", { name: "Sign In" }).click();
  await tess.waitForURL(/\/events/).catch(async () => {
    if (SHOTS) await tess.screenshot({ path: path.join(SHOTS, "12-new-password-signin-failed.png"), fullPage: true });
    throw new Error(`signing in with the new password failed (still on ${tess.url()})`);
  });
  await tess.getByTestId("view-title").getByRole("heading", { name: "Events" }).waitFor();
  // Sign out asks first; Cancel keeps them signed in, Sign out signs out.
  await tess.getByTestId("account-chip").click();
  await tess.locator("dialog.dialog").getByRole("button", { name: "Cancel" }).click();
  await tess.getByTestId("view-title").waitFor();
  await tess.getByTestId("account-chip").click();
  await tess.locator("dialog.dialog").getByRole("button", { name: "Sign Out" }).click();
  await tess.waitForURL(/\/login/);
  await tessCtx.close();
  await renamed.getByRole("button", { name: "Options for Tess Tempest" }).click();
  await shot(page, "12-users-options");
  await renamed.getByRole("menuitem", { name: "Deactivate" }).click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Deactivate" }).click();
  await renamed.getByText("Deactivated").waitFor();
  await renamed.getByRole("button", { name: "Options for Tess Tempest" }).click();
  await renamed.getByRole("menuitem", { name: "Delete User" }).click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Delete User" }).click();
  await renamed.waitFor({ state: "detached" });
  step("Users: added in the drawer with a photo, edited, password updated (they sign in with it; Sign out asks first), deactivated and deleted");

  // ---- Presentation Devices: Register device (drawer, token shown once), options menu: revoke, delete
  await page.goto(`${BASE}/admin/devices`);
  await page.getByTestId("view-title").getByRole("heading", { name: "Presentation Devices" }).waitFor();
  await page.getByTestId("register-device").click();
  const devName = `Spare laptop ${Date.now().toString(36)}`;
  await page.getByTestId("register-drawer").getByLabel("Name").fill(devName);
  await page.getByTestId("register-drawer").getByRole("button", { name: "Register" }).click();
  await page.getByTestId("device-token").locator(".token-box").first().waitFor();
  await shot(page, "13-register-device-drawer");
  await page.getByTestId("device-token").getByRole("button", { name: "Done" }).click();
  const devRow = page.getByTestId("device-row").filter({ hasText: devName });
  await devRow.getByRole("button", { name: `Options for ${devName}` }).click();
  await shot(page, "13-device-options");
  await devRow.getByRole("menuitem", { name: "Revoke" }).click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Revoke" }).click();
  await devRow.getByText("Revoked").waitFor();
  await devRow.getByRole("button", { name: `Options for ${devName}` }).click();
  await devRow.getByRole("menuitem", { name: "Delete Device" }).click();
  await page.locator("dialog.dialog").getByRole("button", { name: "Delete Device" }).click();
  await devRow.waitFor({ state: "detached" });
  step("Presentation Devices: registered in the drawer, revoked and deleted from the options menu");

  console.log("UI CHECK PASSED");
} finally {
  await receiver?.close();
  await browser.close();
}
process.exit(0);
