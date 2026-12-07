// F-45 (T-851): after a break, a player whose playhead moves while no frames are decoded is paused and played, then
// reloaded (the reference script's post-break wedge recovery).
import { describe, expect, test } from "bun:test";
import { EVALUATIONS, EVIDENCE, HEALTHY, installPostBreakWedge, RECENT_RELOAD_MS, TICK_MS } from "../../../src/page/post-break-wedge";
import { FakeClock } from "../../harness/clock";
import { FakeVideo } from "../../harness/media-page";

const setup = (options: { enabled?: boolean; lastReload?: number; hidden?: boolean; pip?: boolean; offline?: () => boolean } = {}) => {
  const clock = new FakeClock();
  const video = new FakeVideo();
  const document: any = { visibilityState: options.hidden ? "hidden" : "visible", pictureInPictureElement: options.pip ? video : null };
  const acted: string[] = [];
  const ran: string[] = [];
  const wedge = installPostBreakWedge(
    { document, timers: clock, now: clock.now, offline: options.offline },
    () => video,
    () => options.enabled !== false,
    { pausePlay: () => (ran.push("pausePlay"), true), reload: () => (ran.push("reload"), true), lastReloadAt: () => options.lastReload ?? 0 },
    (action) => acted.push(action),
  )!;
  // one tick: the playhead moves `seconds`, the decoder gives `frames`
  const tick = (seconds: number, frames: number) => {
    video.currentTime += seconds;
    video.quality.totalVideoFrames += frames;
    clock.advance(TICK_MS);
  };
  const ticks = (count: number, seconds: number, frames: number) => {
    for (let i = 0; i < count; i++) tick(seconds, frames);
  };
  return { clock, video, document, wedge, acted, ran, tick, ticks };
};

describe("installPostBreakWedge", () => {
  test(`after a break, ${EVIDENCE} ticks of a moving playhead with no frames: pause and play; ${EVIDENCE} more: a reload, then the watch ends`, () => {
    const { wedge, acted, ran, ticks } = setup();
    wedge.breakState(true);
    wedge.breakState(false);
    ticks(1, 0.6, 0); // the baseline
    ticks(EVIDENCE - 1, 0.6, 0);
    expect(acted).toEqual([]);
    ticks(1, 0.6, 1);
    expect(acted).toEqual(["pausePlay"]);
    ticks(EVIDENCE, 0.6, 0);
    expect(acted).toEqual(["pausePlay", "reload"]);
    ticks(EVIDENCE * 3, 0.6, 0);
    expect(ran).toEqual(["pausePlay", "reload"]);
  });

  test(`frames decoded: ${HEALTHY} healthy ticks end the watch; 2 to 4 frames keep the evidence`, () => {
    const healthy = setup();
    healthy.wedge.breakState(true);
    healthy.wedge.breakState(false);
    healthy.ticks(1 + HEALTHY, 0.6, 30);
    healthy.ticks(EVIDENCE * 2, 0.6, 0);
    expect(healthy.acted).toEqual([]);

    const ambiguous = setup();
    ambiguous.wedge.breakState(true);
    ambiguous.wedge.breakState(false);
    ambiguous.ticks(1, 0.6, 0);
    ambiguous.ticks(EVIDENCE - 1, 0.6, 0);
    ambiguous.ticks(1, 0.6, 3);
    ambiguous.ticks(1, 0.6, 0);
    expect(ambiguous.acted).toEqual(["pausePlay"]);
  });

  test("no break ended yet, still in a break, after the evaluations, or the setting off: nothing", () => {
    const before = setup();
    before.ticks(EVIDENCE * 3, 0.6, 0);
    expect(before.acted).toEqual([]);

    const inBreak = setup();
    inBreak.wedge.breakState(true);
    inBreak.ticks(EVIDENCE * 3, 0.6, 0);
    expect(inBreak.acted).toEqual([]);

    const spent = setup();
    spent.wedge.breakState(true);
    spent.wedge.breakState(false);
    spent.ticks(EVALUATIONS + 1, 0.6, 30);
    spent.ticks(EVIDENCE * 3, 0.6, 0);
    expect(spent.acted).toEqual([]);

    const off = setup({ enabled: false });
    off.wedge.breakState(true);
    off.wedge.breakState(false);
    off.ticks(EVIDENCE * 3, 0.6, 0);
    expect(off.acted).toEqual([]);
  });

  test("a still playhead (another case), a paused player, or a frame count that goes back (a new element): no evidence", () => {
    const still = setup();
    still.wedge.breakState(true);
    still.wedge.breakState(false);
    still.ticks(EVIDENCE * 3, 0.1, 0);
    expect(still.acted).toEqual([]);

    const paused = setup();
    paused.wedge.breakState(true);
    paused.wedge.breakState(false);
    paused.video.paused = true;
    paused.ticks(EVIDENCE * 3, 0.6, 0);
    expect(paused.acted).toEqual([]);

    const replaced = setup();
    replaced.wedge.breakState(true);
    replaced.wedge.breakState(false);
    replaced.video.quality.totalVideoFrames = 1000;
    replaced.ticks(1, 0.6, 0);
    replaced.ticks(EVIDENCE - 1, 0.6, 0);
    replaced.tick(0.6, -1000);
    replaced.ticks(EVIDENCE - 1, 0.6, 0);
    expect(replaced.acted).toEqual([]);
  });

  test("a hidden page decodes no video: no evidence there, nor from the span hidden; in picture-in-picture it counts", () => {
    const hidden = setup({ hidden: true });
    hidden.wedge.breakState(true);
    hidden.wedge.breakState(false);
    hidden.ticks(EVIDENCE * 3, 0.6, 0);
    expect(hidden.acted).toEqual([]);
    hidden.document.visibilityState = "visible";
    hidden.ticks(EVIDENCE, 0.6, 0);
    expect(hidden.acted).toEqual([]);
    hidden.tick(0.6, 0);
    expect(hidden.acted).toEqual(["pausePlay"]);

    const pip = setup({ hidden: true, pip: true });
    pip.wedge.breakState(true);
    pip.wedge.breakState(false);
    pip.ticks(EVIDENCE + 1, 0.6, 0);
    expect(pip.acted).toEqual(["pausePlay"]);
  });

  test("offline: the evidence dropped, no action spent; back online, it acts", () => {
    let offline = true;
    const { wedge, acted, ticks } = setup({ offline: () => offline });
    wedge.breakState(true);
    wedge.breakState(false);
    ticks(1 + EVIDENCE * 2, 0.6, 0);
    expect(acted).toEqual([]);
    offline = false;
    ticks(EVIDENCE, 0.6, 0);
    expect(acted).toEqual(["pausePlay"]);
  });

  test(`no reload within ${RECENT_RELOAD_MS / 1000} s of another one`, () => {
    const clockStart = new FakeClock().now();
    const { wedge, acted, ticks } = setup({ lastReload: clockStart });
    wedge.breakState(true);
    wedge.breakState(false);
    ticks(1 + EVIDENCE * 2, 0.6, 0);
    expect(acted).toEqual(["pausePlay"]);
  });

  test("an action that does not find the player is not told; one that throws does not reach the page", () => {
    const clock = new FakeClock();
    const video = new FakeVideo();
    const acted: string[] = [];
    const wedge = installPostBreakWedge(
      { timers: clock, now: clock.now },
      () => video,
      () => true,
      { pausePlay: () => false, reload: () => { throw new Error("no player"); }, lastReloadAt: () => 0 },
      (action) => acted.push(action),
    )!;
    wedge.breakState(true);
    wedge.breakState(false);
    expect(() => {
      for (let i = 0; i < 1 + EVIDENCE * 2; i++) {
        video.currentTime += 0.6;
        clock.advance(TICK_MS);
      }
    }).not.toThrow();
    expect(acted).toEqual([]);
  });

  test("without timers: not installed", () => {
    expect(installPostBreakWedge({}, () => null, () => true, { pausePlay: () => true, reload: () => true, lastReloadAt: () => 0 }, () => {})).toBeNull();
  });
});
