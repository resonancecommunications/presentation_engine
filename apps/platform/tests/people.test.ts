import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { GET as listEvents, POST as createEvent } from "@/app/api/events/route";
import { GET as workspace, PATCH as patchEvent } from "@/app/api/events/[id]/route";
import { POST as createItem } from "@/app/api/events/[id]/items/route";
import { POST as upload } from "@/app/api/events/[id]/files/route";
import { GET as checklist } from "@/app/api/events/[id]/checklist/route";
import { GET as readiness } from "@/app/api/events/[id]/readiness/route";
import { GET as activity } from "@/app/api/events/[id]/activity/route";
import { POST as syncOps } from "@/app/api/sync/ops/route";
import { GET as joinStatus } from "@/app/api/events/[id]/join/route";
import { GET as me } from "@/app/api/auth/me/route";
import { DELETE as closeInvite, GET as inviteStatus, POST as openInvite } from "@/app/api/events/[id]/viewers/invite/route";
import { GET as listViewers } from "@/app/api/events/[id]/viewers/route";
import { DELETE as removeViewer } from "@/app/api/events/[id]/viewers/[userId]/route";
import { GET as invite } from "@/app/api/viewer-invite/[token]/route";
import { POST as accept } from "@/app/api/viewer-invite/[token]/accept/route";
import { POST as signup } from "@/app/api/viewer-invite/[token]/signup/route";
import { GET as contacts, POST as addContact } from "@/app/api/events/[id]/contacts/route";
import { DELETE as delContact, PATCH as patchContact } from "@/app/api/events/[id]/contacts/[contactId]/route";
import { PUT as orderContacts } from "@/app/api/events/[id]/contacts/order/route";
import { GET as updates, POST as postUpdate } from "@/app/api/events/[id]/updates/route";
import { DELETE as delUpdate } from "@/app/api/events/[id]/updates/[updateId]/route";
import { GET as getNotify, PUT as putNotify } from "@/app/api/events/[id]/notify/route";
import { DELETE as unsubscribe, POST as subscribe } from "@/app/api/push/subscriptions/route";
import { POST as setStatus } from "@/app/api/events/[id]/status/route";
import { setPushSender } from "@/server/services/push";
import { postUpdate as postUpdateService } from "@/server/services/updates";
import { clearAllRateLimits } from "@/server/auth/rateLimit";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

let db: Db;
let cookie: string; // coordinator
let coordinatorId: string;
let admin: string;
let eventId: string;

const soon = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
async function newEvent(title: string) {
  return (await call(createEvent, { body: { title, venue: "Hall A", startsAt: soon(1), endsAt: soon(1.3) }, cookie })).data.event.id as string;
}
async function openCode(id = eventId) {
  return (await call(openInvite, { method: "POST", params: { id }, cookie: admin })).data.invite.token as string;
}
async function viewer(token: string, email = `v-${Math.random().toString(36).slice(2)}@test.local`) {
  const res = await call(signup, { body: { name: "Vera Viewer", email, password: "viewer-password-1" }, params: { token } });
  expect(res.status).toBe(201);
  return { cookie: (res.headers.get("set-cookie") ?? "").split(";")[0]!, id: res.data.user.id as string, email };
}

beforeEach(async () => {
  db = await setupTestDb();
  const c = await createUserAndLogin(db);
  cookie = c.cookie;
  coordinatorId = c.user.id;
  admin = (await createUserAndLogin(db, "admin")).cookie;
  eventId = await newEvent("Gala");
  setPushSender(null);
});

describe("viewers join by QR code", () => {
  it("only administrators open, renew and close the invite", async () => {
    expect((await call(openInvite, { method: "POST", params: { id: eventId }, cookie })).status).toBe(403);
    expect((await call(inviteStatus, { params: { id: eventId }, cookie })).status).toBe(403);
    const token = await openCode();
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(await openCode()).toBe(token); // opening again keeps the code
    const renewed = (await call(openInvite, { body: { renew: true }, params: { id: eventId }, cookie: admin })).data.invite.token;
    expect(renewed).not.toBe(token);
    expect((await call(invite, { params: { token } })).status).toBe(404); // the old QR code stops working
    expect((await call(invite, { params: { token: renewed } })).data.event).toMatchObject({ id: eventId, title: "Gala", venue: "Hall A" });
    await call(closeInvite, { method: "DELETE", params: { id: eventId }, cookie: admin });
    expect((await call(invite, { params: { token: renewed } })).status).toBe(404);
  });

  it("signs up a viewer who then sees only that event, read-only", async () => {
    const other = await newEvent("Board meeting");
    const v = await viewer(await openCode());
    expect((await call(me, { cookie: v.cookie })).data.user).toMatchObject({ role: "viewer", name: "Vera Viewer" });
    expect((await call(listEvents, { cookie: v.cookie })).data.events.map((e: { id: string }) => e.id)).toEqual([eventId]);

    await call(createItem, { body: { title: "Welcome", plannedStart: soon(1), durationMinutes: 10 }, params: { id: eventId }, cookie });
    const ws = (await call(workspace, { params: { id: eventId }, cookie: v.cookie })).data;
    expect(Object.keys(ws).sort()).toEqual(["contacts", "event", "items", "serverTime", "timeline"]);
    expect(ws.items.map((i: { title: string }) => i.title)).toEqual(["Welcome"]);
    expect((await call(workspace, { params: { id: other }, cookie: v.cookie })).status).toBe(404);

    // default deny: every staff route refuses viewers
    const refused = [
      await call(patchEvent, { method: "PATCH", body: { title: "x" }, params: { id: eventId }, cookie: v.cookie }),
      await call(createItem, { body: { title: "x", plannedStart: soon(1), durationMinutes: 5 }, params: { id: eventId }, cookie: v.cookie }),
      await call(upload, { raw: SAMPLES.pdf(), params: { id: eventId }, cookie: v.cookie, url: "http://localhost:3000/x?filename=a.pdf" }),
      await call(checklist, { params: { id: eventId }, cookie: v.cookie }),
      await call(readiness, { params: { id: eventId }, cookie: v.cookie }),
      await call(activity, { params: { id: eventId }, cookie: v.cookie }),
      await call(joinStatus, { params: { id: eventId }, cookie: v.cookie }),
      await call(syncOps, { body: { ops: [] }, cookie: v.cookie }),
      await call(addContact, { body: { name: "x" }, params: { id: eventId }, cookie: v.cookie }),
      await call(createEvent, { body: { title: "x", startsAt: soon(2), endsAt: soon(2.1) }, cookie: v.cookie }),
    ];
    expect(refused.map((r) => r.status)).toEqual(refused.map(() => 403));

    // an administrator lists and removes viewers
    expect((await call(listViewers, { params: { id: eventId }, cookie: admin })).data.viewers.map((x: { email: string }) => x.email)).toEqual([v.email]);
    await call(removeViewer, { method: "DELETE", params: { id: eventId, userId: v.id }, cookie: admin });
    expect((await call(listEvents, { cookie: v.cookie })).data.events).toEqual([]);
    expect((await call(workspace, { params: { id: eventId }, cookie: v.cookie })).status).toBe(404);
  });

  it("an existing account signs in and joins; staff are only added for notifications", async () => {
    const token = await openCode();
    const v = await viewer(token);
    expect((await call(signup, { body: { name: "Again", email: v.email, password: "viewer-password-1" }, params: { token } })).status).toBe(409);

    const second = await newEvent("Launch");
    const t2 = await openCode(second);
    expect((await call(accept, { method: "POST", params: { token: t2 }, cookie: v.cookie })).data.event.id).toBe(second);
    expect((await call(listEvents, { cookie: v.cookie })).data.events.map((e: { id: string }) => e.id).sort()).toEqual([eventId, second].sort());

    // a coordinator scanning the code stays a coordinator and is notified of updates
    expect((await call(accept, { method: "POST", params: { token: t2 }, cookie })).status).toBe(200);
    expect((await call(me, { cookie })).data.user.role).toBe("coordinator");
    expect((await call(listViewers, { params: { id: second }, cookie: admin })).data.viewers).toHaveLength(1);
    expect((await call(accept, { method: "POST", params: { token: "not-a-real-code-xxxxxxxx" }, cookie })).status).toBe(404);
  });
});

describe("contacts", () => {
  it("staff manage contacts; viewers of the event read them", async () => {
    const a = (await call(addContact, { body: { name: "Sam Stage", role: "Stage manager", phone: "+251 911 000000", email: "" }, params: { id: eventId }, cookie })).data.contact;
    expect(a).toMatchObject({ name: "Sam Stage", role: "Stage manager", phone: "+251 911 000000", email: null });
    const b = (await call(addContact, { body: { name: "Ava AV", role: "AV technician" }, params: { id: eventId }, cookie })).data.contact;
    expect((await call(addContact, { body: { name: "Bad", email: "nope" }, params: { id: eventId }, cookie })).status).toBe(400);

    await call(patchContact, { method: "PATCH", body: { phone: "+251 922 111111" }, params: { id: eventId, contactId: b.id }, cookie });
    await call(orderContacts, { method: "PUT", body: { contactIds: [b.id, a.id] }, params: { id: eventId }, cookie });

    const v = await viewer(await openCode());
    const list = (await call(contacts, { params: { id: eventId }, cookie: v.cookie })).data.contacts;
    expect(list.map((c: { name: string; phone: string }) => [c.name, c.phone])).toEqual([
      ["Ava AV", "+251 922 111111"],
      ["Sam Stage", "+251 911 000000"],
    ]);
    expect((await call(workspace, { params: { id: eventId }, cookie })).data.contacts).toHaveLength(2); // in the staff workspace (offline snapshot)
    expect((await call(patchContact, { method: "PATCH", body: { name: "x" }, params: { id: eventId, contactId: a.id }, cookie: v.cookie })).status).toBe(403);

    // a viewer of another event cannot read them
    const otherViewer = await viewer(await openCode(await newEvent("Other")));
    expect((await call(contacts, { params: { id: eventId }, cookie: otherViewer.cookie })).status).toBe(404);

    await call(delContact, { method: "DELETE", params: { id: eventId, contactId: a.id }, cookie });
    expect((await call(contacts, { params: { id: eventId }, cookie })).data.contacts).toHaveLength(1);

    // archived events are read-only
    for (const status of ["in_preparation", "ready", "live", "completed", "archived"]) await call(setStatus, { body: { status }, params: { id: eventId }, cookie });
    expect((await call(addContact, { body: { name: "Late" }, params: { id: eventId }, cookie })).status).toBe(422);
  });
});

describe("updates", () => {
  it("everyone on the event posts, only staff mark important, authors or staff remove", async () => {
    const v = await viewer(await openCode());
    const fromViewer = await call(postUpdate, { body: { body: "Doors are open" }, params: { id: eventId }, cookie: v.cookie });
    expect(fromViewer.status).toBe(201);
    expect(fromViewer.data.update).toMatchObject({ authorName: "Vera Viewer", body: "Doors are open", important: false });
    expect((await call(postUpdate, { body: { body: "Fire drill", important: true }, params: { id: eventId }, cookie: v.cookie })).status).toBe(403);
    const important = (await call(postUpdate, { body: { body: "Keynote moved to 10:30", important: true }, params: { id: eventId }, cookie })).data.update;

    const list = (await call(updates, { params: { id: eventId }, cookie: v.cookie })).data.updates;
    expect(list.map((u: { body: string }) => u.body)).toEqual(["Keynote moved to 10:30", "Doors are open"]); // newest first
    const since = (await call(updates, { params: { id: eventId }, cookie, url: `http://localhost:3000/x?after=${encodeURIComponent(fromViewer.data.update.createdAt)}` })).data.updates;
    expect(since.map((u: { id: string }) => u.id)).toEqual([important.id]);

    // the viewer cannot remove the coordinator's update; staff can remove anyone's
    expect((await call(delUpdate, { method: "DELETE", params: { id: eventId, updateId: important.id }, cookie: v.cookie })).status).toBe(403);
    expect((await call(delUpdate, { method: "DELETE", params: { id: eventId, updateId: fromViewer.data.update.id }, cookie })).status).toBe(204);
    expect((await call(updates, { params: { id: eventId }, cookie: v.cookie })).data.updates).toHaveLength(1);

    // posting too fast
    clearAllRateLimits();
    for (let i = 0; i < 10; i++) await call(postUpdate, { body: { body: `n${i}` }, params: { id: eventId }, cookie: v.cookie });
    expect((await call(postUpdate, { body: { body: "one more" }, params: { id: eventId }, cookie: v.cookie })).status).toBe(429);
  });

  it("notifies the event's people by push, not the author, and drops gone subscriptions", async () => {
    const sent: { endpoint: string; payload: { title: string; body: string; url: string } }[] = [];
    setPushSender(async (sub, payload) => {
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
      return { statusCode: sub.endpoint.includes("gone") ? 410 : 201 };
    });
    const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: "p256dh-key", auth: "auth-key" } });
    const v = await viewer(await openCode());
    await call(subscribe, { body: sub("https://push.example/viewer-phone"), cookie: v.cookie });
    await call(subscribe, { body: sub("https://push.example/viewer-gone"), cookie: v.cookie });
    await call(subscribe, { body: sub("https://push.example/coordinator"), cookie }); // the event's coordinator
    const admin2 = await createUserAndLogin(db, "admin");
    await call(subscribe, { body: sub("https://push.example/admin"), cookie: admin2.cookie }); // not on this event

    const asViewer = { id: v.id, name: "Vera Viewer", email: v.email, role: "viewer" as const };
    const coord = { id: coordinatorId, name: "Cora", email: "c@test.local", role: "coordinator" as const };

    // the coordinator posts: the viewer's devices get it (one is gone and removed), not the author, not other staff
    expect(await (await postUpdateService(db, coord, eventId, { body: "Running 5 minutes late" })).delivery).toEqual({ sent: 1, removed: 1 });
    expect(sent.map((s) => s.endpoint).sort()).toEqual(["https://push.example/viewer-gone", "https://push.example/viewer-phone"]);
    expect(sent[0]!.payload).toMatchObject({ title: "Gala", body: "Cora: Running 5 minutes late", url: `/events/${eventId}?tab=updates` });

    // the viewer posts: the event's coordinator is notified
    sent.length = 0;
    await (await postUpdateService(db, asViewer, eventId, { body: "Stage is ready" })).delivery;
    expect(sent.map((s) => s.endpoint)).toEqual(["https://push.example/coordinator"]);

    // the coordinator turns notifications off for this event
    expect((await call(getNotify, { params: { id: eventId }, cookie })).data.notify).toBe(true);
    await call(putNotify, { method: "PUT", body: { notify: false }, params: { id: eventId }, cookie });
    sent.length = 0;
    await (await postUpdateService(db, asViewer, eventId, { body: "Thanks" })).delivery;
    expect(sent).toEqual([]);

    await call(unsubscribe, { method: "DELETE", body: { endpoint: "https://push.example/viewer-phone" }, cookie: v.cookie });
    sent.length = 0;
    await call(putNotify, { method: "PUT", body: { notify: true }, params: { id: eventId }, cookie });
    await (await postUpdateService(db, coord, eventId, { body: "Last call" })).delivery;
    expect(sent).toEqual([]);
  });
});
