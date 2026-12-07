// F-46 (T-851): after a move over a hole or a reload, the player plays at 1.1x until it is within 1 s of its buffered
// end, 30 s at most (the reference script's startDriftCorrection).
import { describe, expect, test } from "bun:test";
import { AFTER_RELOAD_MS, behind, CHECK_MS, createDriftCatchUp, MAX_MS, RATE } from "../../../src/page/drift-catch-up";
import { FakeClock } from "../../harness/clock";
import { ranges } from "../../harness/media-page";

const video = (time: number, end: number, readyState = 4) => ({ currentTime: time, playbackRate: 1, buffered: ranges([0, end]), readyState });

describe("createDriftCatchUp", () => {
  test(`at ${RATE}x until 1 s or less from the buffered end, then back to 1x`, () => {
    const clock = new FakeClock();
    const v = video(10, 16);
    const started: number[] = [];
    const drift = createDriftCatchUp(clock, () => v, () => true, (seconds) => started.push(seconds));
    expect(drift.start(v)).toBe(true);
    expect(v.playbackRate).toBe(RATE);
    expect(started).toEqual([6]);
    clock.advance(CHECK_MS * 4);
    expect(v.playbackRate).toBe(RATE);
    v.currentTime = 15.2;
    clock.advance(CHECK_MS);
    expect(v.playbackRate).toBe(1);
    expect(drift.active).toBe(false);
    expect(clock.intervals).toBe(0);
  });

  test(`${MAX_MS / 1000} s at most`, () => {
    const clock = new FakeClock();
    const v = video(10, 100);
    const drift = createDriftCatchUp(clock, () => v, () => true);
    drift.start(v);
    clock.advance(MAX_MS - CHECK_MS);
    expect(v.playbackRate).toBe(RATE);
    clock.advance(CHECK_MS);
    expect(v.playbackRate).toBe(1);
  });

  test("a break stops it at once and none starts in a break; the setting off: none", () => {
    const clock = new FakeClock();
    const v = video(10, 100);
    const drift = createDriftCatchUp(clock, () => v, () => true);
    drift.start(v);
    drift.breakState(true);
    expect(v.playbackRate).toBe(1);
    expect(drift.start(v)).toBe(false);
    drift.breakState(false);
    expect(drift.start(v)).toBe(true);

    const off = createDriftCatchUp(clock, () => v, () => false);
    const other = video(10, 100);
    expect(off.start(other)).toBe(false);
    expect(other.playbackRate).toBe(1);
  });

  test("a rate another script set is not overwritten at the end, and its own rate comes back", () => {
    const clock = new FakeClock();
    const v = video(10, 100);
    v.playbackRate = 1.25;
    const drift = createDriftCatchUp(clock, () => v, () => true);
    drift.start(v);
    drift.stop();
    expect(v.playbackRate).toBe(1.25);
    drift.start(v);
    v.playbackRate = 2;
    drift.stop();
    expect(v.playbackRate).toBe(2);
  });

  test("a new <video> (a reload replaced it): the watch ends", () => {
    const clock = new FakeClock();
    const first = video(10, 100);
    let current = first;
    const drift = createDriftCatchUp(clock, () => current, () => true);
    drift.start(first);
    current = video(0, 50);
    clock.advance(CHECK_MS);
    expect(drift.active).toBe(false);
    expect(current.playbackRate).toBe(1);
  });

  test(`after a reload: ${AFTER_RELOAD_MS / 1000} s later, more than 2 s behind at readyState 3 or more, it starts`, () => {
    const clock = new FakeClock();
    const v = video(10, 15);
    const drift = createDriftCatchUp(clock, () => v, () => true);
    drift.afterReload();
    clock.advance(AFTER_RELOAD_MS - 1);
    expect(v.playbackRate).toBe(1);
    clock.advance(1);
    expect(v.playbackRate).toBe(RATE);

    const near = video(10, 11.5);
    const second = createDriftCatchUp(clock, () => near, () => true);
    second.afterReload();
    clock.advance(AFTER_RELOAD_MS);
    expect(near.playbackRate).toBe(1);

    const loading = video(10, 20, 2);
    const third = createDriftCatchUp(clock, () => loading, () => true);
    third.afterReload();
    clock.advance(AFTER_RELOAD_MS);
    expect(loading.playbackRate).toBe(1);
  });

  test("behind: from the playhead to the end of the last range; NaN without one", () => {
    expect(behind({ currentTime: 5, playbackRate: 1, buffered: ranges([0, 3], [4, 9]) })).toBe(4);
    expect(behind({ currentTime: 5, playbackRate: 1, buffered: ranges() })).toBeNaN();
  });
});
