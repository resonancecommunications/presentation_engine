import { describe, expect, it } from "vitest";
import { mergeRemarks, projectOps, syncOpSchema, type ProjectableWorkspace, type SyncOp } from "./offline.ts";

const E = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const B = "33333333-3333-4333-8333-333333333333";
const C = "44444444-4444-4444-8444-444444444444";

const ws = (): ProjectableWorkspace => ({
  event: { id: E, status: "ready", remarks: null, wentLiveAt: null, completedAt: null },
  items: [
    { id: A, status: "pending", actualStart: null, actualEnd: null, remarks: null },
    { id: B, status: "pending", actualStart: null, actualEnd: null, remarks: "Mic 2" },
  ],
  checklist: [{ id: C, done: false, doneAt: null }],
});

const op = (o: Record<string, unknown>): SyncOp => syncOpSchema.parse({ opId: `op-${Math.random().toString(36).slice(2, 10)}`, eventId: E, ...o });

describe("projectOps", () => {
  it("applies offline status changes with the time they happened, auto-completing and going live", () => {
    const { workspace: w, invalid } = projectOps(ws(), [
      op({ kind: "item.status", itemId: B, status: "in_progress", occurredAt: "2026-12-01T10:30:00Z" }),
      op({ kind: "item.status", itemId: A, status: "in_progress", occurredAt: "2026-12-01T10:00:00Z" }),
    ]);
    expect(invalid).toEqual([]);
    expect(w.items[0]).toMatchObject({ status: "completed", actualStart: "2026-12-01T10:00:00.000Z", actualEnd: "2026-12-01T10:30:00Z" });
    expect(w.items[1]).toMatchObject({ status: "in_progress", actualStart: "2026-12-01T10:30:00.000Z" });
    expect(w.event).toMatchObject({ status: "live", wentLiveAt: "2026-12-01T10:00:00Z" });
  });

  it("applies remarks, checklist ticks and event status; flags what cannot apply", () => {
    const { workspace: w, invalid } = projectOps(ws(), [
      op({ kind: "item.remarks", itemId: B, baseValue: "Mic 2", value: "Mic 2 — battery low", occurredAt: "2026-12-01T10:01:00Z" }),
      op({ kind: "checklist.done", checklistItemId: C, done: true, occurredAt: "2026-12-01T10:02:00Z" }),
      op({ kind: "event.status", status: "completed", occurredAt: "2026-12-01T10:03:00Z" }), // ready -> completed is invalid
      op({ kind: "item.status", itemId: A, status: "completed", occurredAt: "2026-12-01T10:04:00Z" }), // pending -> completed invalid
    ]);
    expect(w.items[1]!.remarks).toBe("Mic 2 — battery low");
    expect(w.checklist[0]).toMatchObject({ done: true, doneAt: "2026-12-01T10:02:00Z" });
    expect(w.event.status).toBe("ready");
    expect(invalid).toHaveLength(2);
  });

  it("does not mutate the input", () => {
    const base = ws();
    projectOps(base, [op({ kind: "item.status", itemId: A, status: "in_progress", occurredAt: "2026-12-01T10:00:00Z" })]);
    expect(base.items[0]!.status).toBe("pending");
  });
});

describe("mergeRemarks", () => {
  it("keeps both texts on conflict and avoids duplicates", () => {
    expect(mergeRemarks(null, "new", "n")).toBe("new");
    expect(mergeRemarks("old", null, "n")).toBe("old");
    expect(mergeRemarks("old", "new", "Offline note by Sara, 10:05")).toBe("old\n\n--- Offline note by Sara, 10:05 ---\nnew");
    expect(mergeRemarks("old plus new", "new", "n")).toBe("old plus new");
  });
});
