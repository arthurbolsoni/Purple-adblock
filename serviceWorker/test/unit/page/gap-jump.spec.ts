// F-33 (T-839, #113, #114): a <video> stuck at the end of a buffered range, with media past a hole that will not be
// filled (an ad segment answered with the blank segment, F-14), is moved to the start of the next range.
// The ranges are those of the Firefox 161 soak of 2026-11-27 (docs/findings/2026-11-27-audio-hole-after-blank.md).
import { describe, expect, test } from "bun:test";
import { gapTarget, installGapJump, MAX_GAP_S, NUDGE_S, STUCK_MS, TICK_MS } from "../../../src/page/gap-jump";
import { FakeClock } from "../../harness/clock";
import { FakeVideo, ranges } from "../../harness/media-page";

describe("gapTarget", () => {
  test("at the end of a range with a hole before the next: the next range's start", () => {
    // the audio's hole 48.04 to 50.05 seen through video.buffered (where both tracks have media)
    expect(gapTarget(ranges([17.45, 36.03], [38.04, 48.04], [50.05, 66.03]), 48.0)).toBeCloseTo(50.05 + NUDGE_S, 5);
    expect(gapTarget(ranges([38.04, 48.04], [50.05, 66.03]), 48.2)).toBeCloseTo(50.05 + NUDGE_S, 5);
  });

  test("in a hole, before the next range: the next range's start", () => {
    expect(gapTarget(ranges([0, 10], [14, 20]), 11.5)).toBeCloseTo(14 + NUDGE_S, 5);
    expect(gapTarget(ranges([14, 20]), 13)).toBeCloseTo(14 + NUDGE_S, 5);
  });

  test("media ahead in its own range, no range after, or a hole too long: none", () => {
    expect(gapTarget(ranges([0, 10], [14, 20]), 8)).toBeNull();
    expect(gapTarget(ranges([0, 10]), 9.95)).toBeNull();
    expect(gapTarget(ranges(), 0)).toBeNull();
    expect(gapTarget(ranges([0, 10], [10 + MAX_GAP_S + 1, 300]), 10)).toBeNull();
  });

  test("a next range shorter than half a second (a few ms left from an old timeline): none", () => {
    expect(gapTarget(ranges([0, 9.25], [66.017, 66.034]), 9.25)).toBeNull();
  });
});

describe("installGapJump", () => {
  const setup = (enabled = true) => {
    const clock = new FakeClock();
    const video = new FakeVideo();
    const jumps: number[] = [];
    const document = { querySelectorAll: (selector: string) => (selector === "video" ? [video] : []) };
    const installed = installGapJump({ document, timers: clock }, () => enabled, (seconds) => jumps.push(seconds));
    return { clock, video, jumps, installed };
  };

  test(`stuck for ${STUCK_MS} ms at a hole: moved past it once, the length told`, () => {
    const { clock, video, jumps, installed } = setup();
    expect(installed).toBe(true);
    (video as any).buffered = ranges([38.04, 48.04], [50.05, 66.03]);
    video.currentTime = 48.0;
    video.readyState = 2;
    clock.advance(STUCK_MS - TICK_MS);
    expect(video.currentTime).toBe(48.0);
    clock.advance(TICK_MS * 2);
    expect(video.currentTime).toBeCloseTo(50.05 + NUDGE_S, 5);
    expect(jumps.map((s) => Math.round(s * 100) / 100)).toEqual([2.1]);
    clock.advance(STUCK_MS * 3);
    expect(jumps).toHaveLength(1);
  });

  test("playing, paused, seeking, or the setting off: left alone", () => {
    const playing = setup();
    (playing.video as any).buffered = ranges([0, 10], [12, 20]);
    playing.video.currentTime = 9.9;
    for (let i = 0; i < 6; i++) {
      playing.clock.advance(TICK_MS);
      playing.video.currentTime += 0.02;
    }
    expect(playing.jumps).toEqual([]);

    for (const state of ["paused", "seeking", "ended"] as const) {
      const still = setup();
      (still.video as any).buffered = ranges([0, 10], [12, 20]);
      still.video.currentTime = 10;
      (still.video as any)[state] = true;
      still.clock.advance(STUCK_MS * 4);
      expect(still.jumps).toEqual([]);
      expect(still.video.currentTime).toBe(10);
    }

    const off = setup(false);
    (off.video as any).buffered = ranges([0, 10], [12, 20]);
    off.video.currentTime = 10;
    off.clock.advance(STUCK_MS * 4);
    expect(off.jumps).toEqual([]);
  });

  test("a buffered getter that throws does not stop the watch", () => {
    const { clock, video, jumps } = setup();
    Object.defineProperty(video, "buffered", { get: () => { throw new Error("gone"); }, configurable: true });
    video.currentTime = 10;
    clock.advance(STUCK_MS * 2);
    Object.defineProperty(video, "buffered", { value: ranges([0, 10], [12, 20]), configurable: true });
    clock.advance(STUCK_MS * 2);
    expect(jumps).toHaveLength(1);
  });

  test("no timers: not installed", () => {
    expect(installGapJump({ document: { querySelectorAll: () => [] } } as any, () => true, () => {})).toBe(false);
  });
});
