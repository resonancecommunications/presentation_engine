import { describe, expect, it } from "vitest";
import { buildReport, dayKey } from "@/lib/report";
import type { ChecklistRow, ItemRow } from "@/lib/types";

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();
let n = 0;
const item = (p: Partial<ItemRow> & Pick<ItemRow, "plannedStart" | "durationMinutes">): ItemRow => ({
  id: `i${n++}`, eventId: "e", title: `Item ${n}`, description: null, status: "pending", actualStart: null, actualEnd: null, remarks: null, displayOrder: n, version: 1, fileIds: [], ...p,
});

describe("event report figures", () => {
  it("groups the program by day and compares it with the plan", () => {
    const items = [
      item({ plannedStart: at(1, 9), durationMinutes: 30, status: "completed", actualStart: at(1, 9, 10), actualEnd: at(1, 9, 45) }),
      item({ plannedStart: at(1, 10), durationMinutes: 60, status: "completed", actualStart: at(1, 10, 2), actualEnd: at(1, 11, 2) }),
      item({ plannedStart: at(2, 9), durationMinutes: 45, status: "skipped" }),
      item({ plannedStart: at(2, 10), durationMinutes: 30, status: "completed", actualStart: at(2, 10), actualEnd: at(2, 10, 40) }),
    ];
    const checklist = [{ done: true }, { done: false }] as ChecklistRow[];
    const { days, summary } = buildReport(items, checklist, new Date(2026, 11, 3).getTime());

    expect(days.map((d) => [d.key, d.number, d.items.length, d.complete])).toEqual([
      [dayKey(at(1, 9)), 1, 2, true],
      [dayKey(at(2, 9)), 2, 2, true],
    ]);
    expect(days[0]!.actualStart).toBe(Date.parse(at(1, 9, 10)));
    expect(days[1]!.skipped).toBe(1);
    expect(summary).toMatchObject({ total: 4, completed: 3, skipped: 1, notRun: 0, startDelay: 10, checklistDone: 1, checklistTotal: 2, complete: true });
    // 2 of 3 started items began within 5 minutes of the plan
    expect(summary.onTimePercent).toBe(67);
    expect(summary.overrun).toBe(10); // last item ended 10 min after its planned end
  });

  it("has no timing figures before anything ran", () => {
    const { days, summary } = buildReport([item({ plannedStart: at(5, 9), durationMinutes: 30 })], [], new Date(2026, 11, 1).getTime());
    expect(days[0]!.complete).toBe(false);
    expect(summary).toMatchObject({ startDelay: null, overrun: null, onTimePercent: null, complete: false, notRun: 1 });
  });
});
