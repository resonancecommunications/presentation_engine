import { describe, expect, it } from "vitest";
import { computeTimeline, type TimelineItemInput } from "./timeline.ts";
import { applyItemStatusTimes, canTransitionEvent, canTransitionItem } from "./domain.ts";

const T0 = Date.parse("2026-12-01T09:00:00Z");
const m = (n: number) => T0 + n * 60_000;

function item(
  id: string,
  plannedOffset: number,
  duration: number,
  status: TimelineItemInput["status"] = "pending",
  actualStart: number | null = null,
  actualEnd: number | null = null,
): TimelineItemInput {
  return { id, status, plannedStart: m(plannedOffset), durationMinutes: duration, actualStart, actualEnd };
}

describe("computeTimeline", () => {
  it("is on schedule before the event starts", () => {
    const t = computeTimeline([item("a", 0, 30), item("b", 30, 15)], m(-60));
    expect(t.currentItemId).toBeNull();
    expect(t.nextItemId).toBe("a");
    expect(t.currentDelayMinutes).toBe(0);
    expect(t.items.map((i) => i.projectedDelayMinutes)).toEqual([0, 0]);
    expect(t.plannedEnd).toBe(m(45));
    expect(t.projectedEnd).toBe(m(45));
  });

  it("propagates a late start to following items", () => {
    // a started 10 minutes late and is still within its 30 minutes
    const t = computeTimeline(
      [item("a", 0, 30, "in_progress", m(10)), item("b", 30, 15), item("c", 60, 10)],
      m(20),
    );
    expect(t.currentItemId).toBe("a");
    expect(t.nextItemId).toBe("b");
    expect(t.currentDelayMinutes).toBe(10);
    const [a, b, c] = t.items;
    expect(a!.startVarianceMinutes).toBe(10);
    expect(a!.isOverrunning).toBe(false);
    expect(b!.projectedStart).toBe(m(40));
    expect(b!.projectedDelayMinutes).toBe(10);
    // c has 15 minutes of slack (planned 60, b projected to end at 55)
    expect(c!.projectedDelayMinutes).toBe(0);
  });

  it("detects an overrunning item and grows the delay with the clock", () => {
    const t = computeTimeline([item("a", 0, 30, "in_progress", m(0)), item("b", 30, 15)], m(42));
    expect(t.items[0]!.isOverrunning).toBe(true);
    expect(t.currentDelayMinutes).toBe(12);
    expect(t.items[1]!.projectedStart).toBe(m(42));
    expect(t.items[1]!.isLate).toBe(true);
  });

  it("records variances for completed items and ignores skipped ones", () => {
    const t = computeTimeline(
      [
        item("a", 0, 30, "completed", m(5), m(40)),
        item("b", 30, 20, "skipped"),
        item("c", 50, 10),
      ],
      m(41),
    );
    const [a, b, c] = t.items;
    expect(a!.startVarianceMinutes).toBe(5);
    expect(a!.endVarianceMinutes).toBe(10);
    expect(a!.durationVarianceMinutes).toBe(5);
    expect(b!.projectedStart).toBeNull();
    // skipped item frees time, so c starts on plan
    expect(c!.projectedStart).toBe(m(50));
    expect(t.completedCount).toBe(1);
    expect(t.skippedCount).toBe(1);
    expect(t.nextItemId).toBe("c");
  });

  it("projects a not-started late item from now", () => {
    const t = computeTimeline([item("a", 0, 30, "delayed")], m(15));
    expect(t.items[0]!.isLate).toBe(true);
    expect(t.items[0]!.projectedDelayMinutes).toBe(15);
    expect(t.currentDelayMinutes).toBe(15);
  });

  it("handles an empty schedule", () => {
    const t = computeTimeline([], m(0));
    expect(t.totalCount).toBe(0);
    expect(t.plannedEnd).toBeNull();
    expect(t.projectedEnd).toBeNull();
  });
});

describe("status rules", () => {
  it("enforces event transitions", () => {
    expect(canTransitionEvent("draft", "in_preparation")).toBe(true);
    expect(canTransitionEvent("draft", "live")).toBe(false);
    expect(canTransitionEvent("ready", "live")).toBe(true);
    expect(canTransitionEvent("archived", "live")).toBe(false);
  });

  it("enforces item transitions", () => {
    expect(canTransitionItem("pending", "in_progress")).toBe(true);
    expect(canTransitionItem("pending", "completed")).toBe(false);
    expect(canTransitionItem("completed", "in_progress")).toBe(true);
  });

  it("stamps and clears actual times", () => {
    const now = new Date(m(3));
    const started = applyItemStatusTimes({ actualStart: null, actualEnd: null }, "in_progress", now);
    expect(started).toEqual({ actualStart: now, actualEnd: null });
    const done = applyItemStatusTimes(started, "completed", new Date(m(30)));
    expect(done.actualStart).toEqual(now);
    expect(done.actualEnd).toEqual(new Date(m(30)));
    // reopening keeps the original start
    expect(applyItemStatusTimes(done, "in_progress", new Date(m(31))).actualStart).toEqual(now);
    expect(applyItemStatusTimes(done, "pending", now)).toEqual({ actualStart: null, actualEnd: null });
  });
});
