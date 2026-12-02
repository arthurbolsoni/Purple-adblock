// F-36 (T-841): a <video> that plays, holds media ahead and does not move is restarted (the Twitch player's pause and
// play). The figures are those of the two loads of 2026-11-27 on Firefox 161: the playhead at 0.02 s, moved 0.1 s every
// 6 to 7 s by the Twitch player, the buffer growing a second a second to 31 s, no frame decoded.
import { describe, expect, test } from "bun:test";
import { installStuckRestart, AHEAD_S, MOVED_S, REPEAT_MS, STUCK_MS, TICK_MS } from "../../../src/page/stuck-restart";
import { FakeClock } from "../../harness/clock";
import { FakeVideo, ranges } from "../../harness/media-page";

const setup = ({ enabled = true, found = true } = {}) => {
  const clock = new FakeClock();
  const video = new FakeVideo();
  const document: any = { visibilityState: "visible", querySelectorAll: (selector: string) => (selector === "video" ? [video] : []) };
  const restarts: number[] = [];
  const told: { seconds: number; ahead: number }[] = [];
  const installed = installStuckRestart(
    { document, timers: clock, now: clock.now },
    () => enabled,
    () => {
      restarts.push(clock.now());
      return found;
    },
    (seconds, ahead) => told.push({ seconds, ahead }),
  );
  // the buffer grows a second a second from `start`, as media arrives while the playhead stands
  const stand = (ms: number, { from = 1.6, at = 0.02, crawl = 0 } = {}) => {
    const begun = clock.now();
    for (let passed = 0; passed < ms; passed += TICK_MS) {
      const seconds = (clock.now() - begun) / 1000;
      video.currentTime = at + crawl * Math.floor(seconds / 6);
      (video as any).buffered = ranges([0.02, from + seconds]);
      clock.advance(TICK_MS);
    }
  };
  return { clock, video, document, restarts, told, installed, stand };
};

describe("installStuckRestart", () => {
  test("the playhead still with the buffer growing past it: one restart, once the buffer holds 8 s ahead", () => {
    const { restarts, told, stand, installed } = setup();
    expect(installed).toBe(true);
    stand(5500);
    expect(restarts).toEqual([]);
    stand(3000, { from: 1.6 + 5.5 });
    expect(restarts).toHaveLength(1);
    expect(told).toHaveLength(1);
    expect(told[0].seconds).toBeGreaterThanOrEqual(STUCK_MS / 1000);
    expect(told[0].ahead).toBeGreaterThanOrEqual(AHEAD_S);
  });

  test("moved 0.1 s every 6 s by the Twitch player: still a restart", () => {
    const { restarts, stand } = setup();
    stand(12_000, { crawl: 0.1 });
    expect(restarts).toHaveLength(1);
  });

  test(`again only ${REPEAT_MS / 1000} s after the last one`, () => {
    const { restarts, stand, clock } = setup();
    stand(40_000);
    expect(restarts.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < restarts.length; i++) expect(restarts[i] - restarts[i - 1]).toBeGreaterThanOrEqual(REPEAT_MS);
    expect(clock.now()).toBeGreaterThan(restarts[0]);
  });

  test("playing, paused, ended, a hidden tab, or the setting off: none", () => {
    const playing = setup();
    for (let i = 0; i < 40; i++) {
      playing.video.currentTime = 10 + i * 0.5;
      (playing.video as any).buffered = ranges([0, 30 + i * 0.5]);
      playing.clock.advance(TICK_MS);
    }
    expect(playing.restarts).toEqual([]);

    for (const state of ["paused", "ended"] as const) {
      const held = setup();
      (held.video as any)[state] = true;
      held.stand(20_000);
      expect(held.restarts).toEqual([]);
    }

    const hidden = setup();
    hidden.document.visibilityState = "hidden";
    hidden.stand(20_000);
    expect(hidden.restarts).toEqual([]);

    const off = setup({ enabled: false });
    off.stand(20_000);
    expect(off.restarts).toEqual([]);
  });

  test("the Twitch player filling its buffer after a stall (under 8 s ahead), or waiting at the live edge: none", () => {
    const filling = setup();
    for (let i = 0; i < 24; i++) {
      filling.video.currentTime = 448.5;
      (filling.video as any).buffered = ranges([446.5, 448.5 + Math.min(6, i * 0.5)]);
      filling.clock.advance(TICK_MS);
    }
    expect(filling.restarts).toEqual([]);

    const edge = setup();
    for (let i = 0; i < 40; i++) {
      edge.video.currentTime = 60;
      (edge.video as any).buffered = ranges([30, 60.05]);
      edge.clock.advance(TICK_MS);
    }
    expect(edge.restarts).toEqual([]);
  });

  test("a seek that does not end counts as standing; the timeline starting over starts the count again", () => {
    const seeking = setup();
    seeking.video.seeking = true;
    seeking.stand(12_000);
    expect(seeking.restarts).toHaveLength(1);

    const again = setup();
    again.stand(5000);
    again.video.currentTime = 0;
    (again.video as any).buffered = ranges([0, 9]);
    again.clock.advance(TICK_MS);
    again.stand(5000, { from: 9, at: 0.02 });
    expect(again.restarts).toEqual([]);
  });

  test("no player found: told nothing, tried again after the same wait; a buffered getter that throws breaks nothing", () => {
    const { restarts, told, stand } = setup({ found: false });
    stand(40_000);
    expect(restarts.length).toBeGreaterThanOrEqual(2);
    expect(told).toEqual([]);

    const broken = setup();
    Object.defineProperty(broken.video, "buffered", { get: () => { throw new Error("gone"); }, configurable: true });
    broken.clock.advance(20_000);
    expect(broken.restarts).toEqual([]);
  });

  // soak of 2026-11-27: the page's timers stopped for 8 s while the video played (240 frames decoded); the first tick
  // after them saw the time 0.5 s further and 8 s of clock gone
  test("timers that stop for seconds are not seconds of a still playhead", () => {
    // a browser runs a late interval once: the tick is called by hand, the clock set between calls
    let time = 1_000_000;
    let tick = () => {};
    const video = new FakeVideo();
    const restarts: number[] = [];
    installStuckRestart(
      { document: { visibilityState: "visible", querySelectorAll: () => [video] }, timers: { setInterval: (run: () => void) => (tick = run) }, now: () => time },
      () => true,
      () => (restarts.push(time), true),
      () => {},
    );
    video.currentTime = 5.7;
    (video as any).buffered = ranges([0, 20]);
    tick();
    time += 8000;
    video.currentTime = 6.1;
    (video as any).buffered = ranges([0, 28]);
    tick();
    time += TICK_MS;
    tick();
    expect(restarts).toEqual([]);
    // seen still at every tick for 6 s: restarted
    for (let passed = 0; passed < STUCK_MS; passed += TICK_MS) {
      time += TICK_MS;
      tick();
    }
    expect(restarts).toHaveLength(1);
  });

  test("no timers: not installed", () => {
    expect(installStuckRestart({ document: { querySelectorAll: () => [] } } as any, () => true, () => true, () => {})).toBe(false);
    expect(MOVED_S).toBeLessThan(1);
  });
});
