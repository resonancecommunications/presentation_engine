import { describe, expect, it } from "vitest";
import { commandSchema } from "./protocol.ts";
import { applyTimer, formatTimer, initialTimer, timerRemainingMs, type TimerState } from "./timer.ts";

const ok = (r: TimerState | string): TimerState => {
  if (typeof r === "string") throw new Error(r);
  return r;
};

describe("stage timer", () => {
  it("sets, starts, pauses, resumes and resets", () => {
    let t = ok(applyTimer(initialTimer(), { action: "SET", seconds: 600, label: " Keynote " }, 0));
    expect(t).toMatchObject({ durationSeconds: 600, remainingMs: 600_000, running: false, label: "Keynote" });

    t = ok(applyTimer(t, { action: "START" }, 1_000));
    expect(t.endsAt).toBe(601_000);
    expect(timerRemainingMs(t, 61_000)).toBe(540_000);

    t = ok(applyTimer(t, { action: "PAUSE" }, 61_000));
    expect(t).toMatchObject({ running: false, remainingMs: 540_000, endsAt: null });
    expect(timerRemainingMs(t, 999_999)).toBe(540_000); // frozen while paused

    t = ok(applyTimer(t, { action: "START" }, 100_000));
    expect(t.endsAt).toBe(640_000);

    t = ok(applyTimer(t, { action: "RESET" }, 200_000));
    expect(t).toMatchObject({ running: false, remainingMs: 600_000 });
  });

  it("keeps counting into overtime and restarts from the full length", () => {
    let t = ok(applyTimer(initialTimer(), { action: "SET", seconds: 60 }, 0));
    t = ok(applyTimer(t, { action: "START" }, 0));
    expect(timerRemainingMs(t, 72_000)).toBe(-12_000);
    t = ok(applyTimer(t, { action: "PAUSE" }, 72_000));
    t = ok(applyTimer(t, { action: "START" }, 80_000));
    expect(t.endsAt).toBe(140_000);
  });

  it("adds and removes time, also while running", () => {
    let t = ok(applyTimer(initialTimer(), { action: "SET", seconds: 300 }, 0));
    t = ok(applyTimer(t, { action: "ADJUST", seconds: 60 }, 0));
    expect(t.remainingMs).toBe(360_000);
    t = ok(applyTimer(t, { action: "START" }, 0));
    t = ok(applyTimer(t, { action: "ADJUST", seconds: -60 }, 10_000));
    expect(timerRemainingMs(t, 10_000)).toBe(290_000);
  });

  it("shows and hides without touching the countdown", () => {
    let t = ok(applyTimer(initialTimer(), { action: "START" }, 0));
    t = ok(applyTimer(t, { action: "SHOW", style: "full" }, 5_000));
    expect(t).toMatchObject({ visible: true, style: "full", running: true, endsAt: 300_000 });
    t = ok(applyTimer(t, { action: "HIDE" }, 6_000));
    expect(t).toMatchObject({ visible: false, running: true, endsAt: 300_000 });
  });

  it("changes the title and style alone", () => {
    const t = ok(applyTimer(initialTimer(), { action: "UPDATE", label: "Q&A", style: "full" }, 0));
    expect(t).toMatchObject({ label: "Q&A", style: "full", visible: false, running: false });
    expect(ok(applyTimer(t, { action: "UPDATE", label: "  " }, 0)).label).toBeNull();
  });

  it("is shown and hidden per screen", () => {
    let t = ok(applyTimer(initialTimer(), { action: "SHOW", screen: "led" }, 0));
    t = ok(applyTimer(t, { action: "SHOW", screen: "proj" }, 0));
    expect(t).toMatchObject({ screens: ["led", "proj"], visible: true });
    t = ok(applyTimer(t, { action: "HIDE", screen: "led" }, 0));
    expect(t).toMatchObject({ screens: ["proj"], visible: true });
    t = ok(applyTimer(t, { action: "HIDE", screen: "proj" }, 0));
    expect(t).toMatchObject({ screens: [], visible: false });
    // no screen named: the main screen
    expect(ok(applyTimer(initialTimer(), { action: "SHOW" }, 0)).screens).toEqual(["main"]);
  });

  it("moves the corner timer to any corner", () => {
    expect(initialTimer().corner).toBe("top-right");
    const t = ok(applyTimer(initialTimer(), { action: "UPDATE", corner: "bottom-left" }, 0));
    expect(t).toMatchObject({ corner: "bottom-left", style: "corner", running: false });
    expect(ok(applyTimer(t, { action: "SHOW" }, 0)).corner).toBe("bottom-left");
    expect(commandSchema.safeParse({ type: "TIMER", action: "UPDATE", corner: "bottom-right" }).success).toBe(true);
    expect(commandSchema.safeParse({ type: "TIMER", action: "UPDATE", corner: "middle" }).success).toBe(false);
  });

  it("rejects invalid lengths", () => {
    expect(applyTimer(initialTimer(), { action: "SET", seconds: 0 }, 0)).toMatch(/between/);
    expect(applyTimer(initialTimer(), { action: "SET" }, 0)).toMatch(/between/);
    expect(applyTimer(initialTimer(), { action: "ADJUST", seconds: 0 }, 0)).toMatch(/whole/);
    expect(commandSchema.safeParse({ type: "TIMER", action: "EXPLODE" }).success).toBe(false);
    expect(commandSchema.safeParse({ type: "TIMER", action: "SET", seconds: 90, style: "full" }).success).toBe(true);
  });

  it("formats the time", () => {
    expect(formatTimer(300_000)).toBe("5:00");
    expect(formatTimer(299_001)).toBe("5:00");
    expect(formatTimer(298_500)).toBe("4:59");
    expect(formatTimer(3_723_000)).toBe("1:02:03");
    expect(formatTimer(0)).toBe("0:00");
    expect(formatTimer(-500)).toBe("0:00");
    expect(formatTimer(-12_000)).toBe("-0:12");
  });
});
