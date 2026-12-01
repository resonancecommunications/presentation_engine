import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { POST as createEvent } from "@/app/api/events/route";
import { POST as defaults } from "@/app/api/events/[id]/checklist/defaults/route";
import { GET as listTemplates, POST as createTemplate } from "@/app/api/checklist-templates/route";
import { DELETE as deleteTemplate, GET as getTemplate, PUT as putTemplate } from "@/app/api/checklist-templates/[id]/route";
import { GET as getImage, PUT as putImage } from "@/app/api/checklist-templates/[id]/image/route";
import { CHECKLIST_TEMPLATE_PRESETS } from "@resonance/shared";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

let db: Db;
let cookie: string;
let eventId: string;

beforeEach(async () => {
  db = await setupTestDb();
  cookie = (await createUserAndLogin(db)).cookie;
  eventId = (await call(createEvent, { body: { title: "Summit", startsAt: "2026-12-01T09:00:00Z", endsAt: "2026-12-01T17:00:00Z" }, cookie })).data.event.id;
});

type T = { id: string; name: string; items: { section: string; title: string }[] };

describe("checklist templates", () => {
  it("are seeded with the premade checklists by type of event, in order", async () => {
    const { templates } = (await call(listTemplates, { cookie })).data as { templates: T[] };
    expect(templates.map((t) => t.name)).toEqual(CHECKLIST_TEMPLATE_PRESETS.map((p) => p.name));
    expect(templates[1]!.items).toEqual(CHECKLIST_TEMPLATE_PRESETS[1]!.items);
  });

  it("can be created, edited and deleted", async () => {
    const created = await call(createTemplate, { body: { name: "Graduation", items: [{ section: "before", title: "Names checked" }] }, cookie });
    expect(created.status).toBe(201);
    const id = created.data.template.id as string;
    const put = await call(putTemplate, {
      method: "PUT",
      params: { id },
      body: { name: "Graduation ceremony", description: "Schools", items: [{ section: "during", title: "Names read in order" }] },
      cookie,
    });
    expect(put.data.template).toMatchObject({ name: "Graduation ceremony", description: "Schools", items: [{ section: "during", title: "Names read in order" }] });
    expect((await call(putTemplate, { method: "PUT", params: { id }, body: { name: "", items: [] }, cookie })).status).toBe(400);
    expect((await call(deleteTemplate, { method: "DELETE", params: { id }, cookie })).status).toBe(200);
    expect((await call(getTemplate, { params: { id }, cookie })).status).toBe(404);
  });

  it("start an event's checklist from the chosen template, once", async () => {
    const { templates } = (await call(listTemplates, { cookie })).data as { templates: T[] };
    const wedding = templates.find((t) => t.name === "Wedding")!;
    const first = await call(defaults, { method: "POST", params: { id: eventId }, body: { templateId: wedding.id }, cookie });
    expect(first.data.added).toBe(wedding.items.length);
    expect(first.data.checklist.map((i: { title: string }) => i.title)).toContain("First dance and entrance music cued");
    expect((await call(defaults, { method: "POST", params: { id: eventId }, body: { templateId: wedding.id }, cookie })).data.added).toBe(0);
    const missing = await call(defaults, { method: "POST", params: { id: eventId }, body: { templateId: "00000000-0000-4000-8000-000000000000" }, cookie });
    expect(missing.status).toBe(404);
  });

  it("change the picture: a built-in illustration, an uploaded image (images only), back to automatic; duplicates keep the illustration", async () => {
    const id = (await call(createTemplate, { body: { name: "Graduation", items: [] }, cookie })).data.template.id as string;
    expect((await call(getTemplate, { params: { id }, cookie })).data.template).toMatchObject({ art: null, imageUrl: null });
    expect((await call(putImage, { method: "PUT", params: { id }, body: { art: "concert" }, cookie })).data.template).toMatchObject({ art: "concert", imageUrl: null });
    expect((await call(putImage, { method: "PUT", params: { id }, body: { art: "nope" }, cookie })).status).toBe(400);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)]);
    const up = await call(putImage, { method: "PUT", params: { id }, raw: jpeg, headers: { "content-type": "image/jpeg" }, cookie });
    expect(up.data.template.imageUrl).toMatch(new RegExp(`^/api/checklist-templates/${id}/image\\?v=\\d+$`));
    expect((await call(getImage, { params: { id }, cookie })).headers.get("content-type")).toBe("image/jpeg");
    expect((await call(putImage, { method: "PUT", params: { id }, raw: SAMPLES.pdf(), cookie })).status).toBe(415);
    // Picking an illustration (or automatic) drops the uploaded image.
    expect((await call(putImage, { method: "PUT", params: { id }, body: { art: null }, cookie })).data.template).toMatchObject({ art: null, imageUrl: null });
    expect((await call(getImage, { params: { id }, cookie })).status).toBe(404);
    const copy = await call(createTemplate, { body: { name: "Copy", items: [], art: "wedding" }, cookie });
    expect(copy.data.template.art).toBe("wedding");
  });
});
