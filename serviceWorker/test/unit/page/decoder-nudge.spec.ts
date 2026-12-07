// F-44 (T-851): the player's <video> stopped inside media it holds, around a break, moved 2 s ahead (the reference script's
// nudgeStuckDecoder). The reference script's case: playhead 380.4 s inside 352.0 to 403.2 at readyState 1 on the 360p backup.
import { describe, expect, test } from "bun:test";
import { AFTER_BREAK_MS, AHEAD_S, installDecoderNudge, MAX_NUDGES, NUDGE_S, nudgeTarget, STUCK_TICKS, TICK_MS } from "../../../src/page/decoder-nudge";
import { FakeClock } from "../../harness/clock";
import { FakeVideo, ranges } from "../../harness/media-page";

describe("nudgeTarget", () => {
  test("inside a range with 4 s or more ahead: 2 s ahead", () => {
    expect(nudgeTarget(ranges([352.0, 403.2]), 380.4)).toBeCloseTo(380.4 + NUDGE_S, 5);
    expect(nudgeTarget(ranges([10, 20], [30.1, 40]), 30)).toBeCloseTo(32, 5);
  });

  test(`under ${AHEAD_S} s ahead, outside every range, or no ranges: none`, () => {
    expect(nudgeTarget(ranges([352.0, 383.0]), 380.4)).toBeNull();
    expect(nudgeTarget(ranges([10, 20], [30, 40]), 25)).toBeNull();
    expect(nudgeTarget(ranges(), 0)).toBeNull();
    expect(nudgeTarget(undefined, 0)).toBeNull();
  });
});

describe("installDecoderNudge", () => {
  const setup = (enabled = true) => {
    const clock = new FakeClock();
    const video = new FakeVideo();
    (video as any).buffered = ranges([352.0, 403.2]);
    video.currentTime = 380.4;
    video.readyState = 1;
    const nudges: [number, number][] = [];
    let player: FakeVideo | null = video;
    const nudge = installDecoderNudge({ timers: clock, now: clock.now }, () => player, () => enabled, (from, to) => nudges.push([from, to]))!;
    return { clock, video, nudges, nudge, setPlayer: (v: FakeVideo | null) => (player = v) };
  };
  const stuck = (clock: FakeClock) => clock.advance(TICK_MS * (STUCK_TICKS + 1));

  test(`in a break, still for ${STUCK_TICKS} ticks at readyState 1 with media ahead: moved ${NUDGE_S} s, told before`, () => {
    const { clock, video, nudges, nudge } = setup();
    nudge.breakState(true);
    clock.advance(TICK_MS * STUCK_TICKS);
    expect(video.currentTime).toBe(380.4);
    clock.advance(TICK_MS);
    expect(video.currentTime).toBeCloseTo(382.4, 5);
    expect(nudges).toEqual([[380.4, 382.4]]);
  });

  test(`at most ${MAX_NUDGES} a break; the next break counts again`, () => {
    const { clock, video, nudges, nudge } = setup();
    nudge.breakState(true);
    for (let i = 0; i < 4; i++) {
      video.currentTime = 380.4;
      stuck(clock);
    }
    expect(nudges).toHaveLength(MAX_NUDGES);
    nudge.breakState(false);
    nudge.breakState(true);
    video.currentTime = 380.4;
    stuck(clock);
    expect(nudges).toHaveLength(MAX_NUDGES + 1);
  });

  test(`after a break: for ${AFTER_BREAK_MS / 1000} s; outside a break and its window: left alone`, () => {
    const after = setup();
    after.nudge.breakState(true);
    after.nudge.breakState(false);
    stuck(after.clock);
    expect(after.nudges).toHaveLength(1);

    const late = setup();
    late.nudge.breakState(true);
    late.nudge.breakState(false);
    late.video.readyState = 4; // playing through the window
    late.clock.advance(AFTER_BREAK_MS + TICK_MS);
    late.video.readyState = 1;
    stuck(late.clock);
    expect(late.nudges).toEqual([]);

    const never = setup();
    stuck(never.clock);
    expect(never.nudges).toEqual([]);
  });

  test("playing, paused, at readyState 3, under 4 s ahead, the setting off, or no player: left alone", () => {
    const moving = setup();
    moving.nudge.breakState(true);
    for (let i = 0; i < 6; i++) {
      moving.video.currentTime += 0.5;
      moving.clock.advance(TICK_MS);
    }
    expect(moving.nudges).toEqual([]);

    const paused = setup();
    paused.nudge.breakState(true);
    paused.video.paused = true;
    stuck(paused.clock);
    expect(paused.nudges).toEqual([]);

    const ready = setup();
    ready.nudge.breakState(true);
    ready.video.readyState = 3;
    stuck(ready.clock);
    expect(ready.nudges).toEqual([]);

    const short = setup();
    short.nudge.breakState(true);
    (short.video as any).buffered = ranges([352.0, 382.0]);
    stuck(short.clock);
    expect(short.nudges).toEqual([]);

    const off = setup(false);
    off.nudge.breakState(true);
    stuck(off.clock);
    expect(off.nudges).toEqual([]);

    const none = setup();
    none.setPlayer(null);
    none.nudge.breakState(true);
    stuck(none.clock);
    expect(none.nudges).toEqual([]);
  });

  test("a <video> whose buffered throws: no error reaches the page, the next tick reads it again", () => {
    const { clock, video, nudges, nudge } = setup();
    nudge.breakState(true);
    Object.defineProperty(video, "buffered", { configurable: true, get: () => { throw new Error("gone"); } });
    expect(() => stuck(clock)).not.toThrow();
    Object.defineProperty(video, "buffered", { configurable: true, value: ranges([352.0, 403.2]) });
    stuck(clock);
    expect(nudges).toHaveLength(1);
  });

  test("without timers: not installed", () => {
    expect(installDecoderNudge({}, () => null, () => true, () => {})).toBeNull();
  });
});
