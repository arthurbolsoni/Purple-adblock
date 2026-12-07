// e2e/playback-metrics.js runs in the twitch.tv page during the level 3 soaks (e2e/soak.py MONITOR). Here it reads a
// fake <video> one tick a second on a fake clock: each case sets the element's state between ticks and checks the
// events and per-second values it gives.
import { describe, expect, test } from "bun:test";
import { join } from "path";

const SOURCE = await Bun.file(join(import.meta.dir, "playback-metrics.js")).text();
const createPlaybackMetrics = new Function(`${SOURCE}; return createPlaybackMetrics;`)();

const ranges = (list: number[][]) => ({ length: list.length, start: (i: number) => list[i][0], end: (i: number) => list[i][1] });

class FakeVideo {
  currentTime = 0;
  paused = false;
  ended = false;
  readyState = 4;
  networkState = 1;
  videoHeight = 720;
  playbackRate = 1;
  error: { code: number } | null = null;
  buffered = ranges([[0, 30]]);
  seekable = ranges([[0, 30]]);
  frames = 0;
  getVideoPlaybackQuality() {
    return { totalVideoFrames: this.frames, droppedVideoFrames: 0, corruptedVideoFrames: 0 };
  }
}

const START = 1_000_000;

function harness() {
  let clock = START;
  const events: any[] = [];
  const metrics = createPlaybackMetrics({ now: () => clock, push: (e: any) => events.push(e) });
  const doc = { visibilityState: "visible" };
  // one tick, a second after the last one; `change` sets the element's state first
  const step = (video: FakeVideo | null, change?: (v: FakeVideo) => void) => {
    clock += 1000;
    if (video && change) change(video);
    metrics.tick(metrics.read(video, doc));
  };
  const of = (type: string) => events.filter((e) => e.type === type);
  return { metrics, events, doc, step, of };
}

// the playhead advancing a second and the decoder adding 60 frames
const play = (v: FakeVideo) => {
  v.currentTime += 1;
  v.frames += 60;
};

describe("playback metrics: freezes", () => {
  test("a playhead frozen just before a hole in the buffer: where 'gap', from its first still tick until it moves", () => {
    const h = harness();
    const v = new FakeVideo();
    v.buffered = ranges([[0, 10], [12, 30]]);
    v.currentTime = 8.9;
    h.step(v);
    h.step(v, (x) => {
      play(x);
      x.readyState = 2;
      x.networkState = 2;
    });
    h.step(v);
    h.step(v);
    h.step(v, (x) => {
      x.currentTime = 12.05;
      x.readyState = 4;
      x.frames += 30;
    });
    const [freeze] = h.of("freeze");
    expect(freeze).toMatchObject({ wall: START + 2000, currentTime: 9.9, where: "gap", ahead: 0.1, next: 2.1, readyState: 2, loading: true });
    expect(freeze.ranges).toEqual([[0, 10], [12, 30]]);
    expect(h.of("freezeEnd")).toEqual([
      { wall: START + 5000, type: "freezeEnd", seconds: 3, how: "moving", currentTime: 12.1, frames: 30, height: 720, readyState: 4 },
    ]);
  });

  test("frozen inside buffered data with 4 s or more ahead: where 'stuck'; with nothing after it: 'starved'", () => {
    const stuck = harness();
    const a = new FakeVideo();
    a.currentTime = 5;
    stuck.step(a);
    stuck.step(a);
    expect(stuck.of("freeze")[0]).toMatchObject({ where: "stuck", ahead: 25, next: null });

    const starved = harness();
    const b = new FakeVideo();
    b.buffered = ranges([[0, 10]]);
    b.currentTime = 9.95;
    starved.step(b);
    starved.step(b);
    expect(starved.of("freeze")[0]).toMatchObject({ where: "starved", ahead: 0.1, next: null });
  });

  test("a paused playhead is not a freeze; a pause ends one", () => {
    const h = harness();
    const v = new FakeVideo();
    v.currentTime = 5;
    h.step(v);
    h.step(v);
    h.step(v, (x) => (x.paused = true));
    h.step(v);
    expect(h.of("freeze")).toHaveLength(1);
    expect(h.of("freezeEnd")[0]).toMatchObject({ how: "paused", seconds: 2 });
  });
});

describe("playback metrics: frozen picture with the playhead moving", () => {
  test("two ticks with the playhead advancing and at most 1 frame decoded start a wedge; 5 frames or more end it", () => {
    const h = harness();
    const v = new FakeVideo();
    h.step(v);
    h.step(v, (x) => (x.currentTime += 1));
    expect(h.of("wedge")).toHaveLength(0);
    h.step(v, (x) => (x.currentTime += 1));
    h.step(v, play);
    expect(h.of("wedge")).toHaveLength(1);
    expect(h.of("wedge")[0]).toMatchObject({ wall: START + 1000, advanced: 2, framesDecoded: 0, currentTime: 2 });
    expect(h.of("wedgeEnd")).toEqual([{ wall: START + 4000, type: "wedgeEnd", seconds: 3, how: "frames", advanced: 3, frames: 60 }]);
  });

  test("a hidden page decodes no video: no wedge while hidden", () => {
    const h = harness();
    const v = new FakeVideo();
    h.doc.visibilityState = "hidden";
    h.step(v);
    h.step(v, (x) => (x.currentTime += 1));
    h.step(v, (x) => (x.currentTime += 1));
    h.step(v, (x) => (x.currentTime += 1));
    expect(h.of("wedge")).toHaveLength(0);
    expect(h.of("hidden")).toEqual([{ wall: START + 1000, type: "hidden", on: true }]);
  });

  test("the playhead stopping ends the wedge (a freeze takes over)", () => {
    const h = harness();
    const v = new FakeVideo();
    h.step(v);
    h.step(v, (x) => (x.currentTime += 1));
    h.step(v, (x) => (x.currentTime += 1));
    h.step(v);
    expect(h.of("wedgeEnd")[0]).toMatchObject({ how: "frozen" });
    expect(h.of("freeze")).toHaveLength(1);
  });
});

describe("playback metrics: element, picture, jumps and states", () => {
  test("a replaced <video> (a reload): an element event, and the freeze on the old one ends", () => {
    const h = harness();
    const a = new FakeVideo();
    a.currentTime = 5;
    h.step(a);
    h.step(a);
    const b = new FakeVideo();
    h.step(b);
    h.step(null);
    expect(h.of("element")).toEqual([
      { wall: START + 3000, type: "element", from: 1, to: 2, currentTime: 0 },
      { wall: START + 4000, type: "element", from: 2, to: null, currentTime: null },
    ]);
    expect(h.of("freezeEnd")[0]).toMatchObject({ how: "element", frames: null });
  });

  test("picture height changes, across a reload too", () => {
    const h = harness();
    const a = new FakeVideo();
    a.videoHeight = 360;
    h.step(a);
    h.step(a, (x) => {
      play(x);
      x.videoHeight = 720;
    });
    const b = new FakeVideo();
    b.videoHeight = 1080;
    h.step(b);
    expect(h.of("picture").map((e) => [e.from, e.to])).toEqual([[360, 720], [720, 1080]]);
  });

  test("the playhead moving 3 s or more past the clock, or 1 s or more back: a jump", () => {
    const h = harness();
    const v = new FakeVideo();
    v.currentTime = 10;
    h.step(v);
    h.step(v, (x) => (x.currentTime = 20));
    h.step(v, (x) => (x.currentTime = 2));
    h.step(v, play);
    expect(h.of("jump").map((e) => [e.from, e.to, e.seconds])).toEqual([[10, 20, 9], [20, 2, -19]]);
  });

  test("paused on a hidden page, the loading state, a media error and the playback rate", () => {
    const h = harness();
    const v = new FakeVideo();
    h.step(v);
    h.step(v, (x) => {
      x.readyState = 1;
      x.networkState = 2;
    });
    h.step(v, (x) => {
      x.readyState = 4;
      x.networkState = 1;
      x.playbackRate = 1.1;
      play(x);
    });
    h.doc.visibilityState = "hidden";
    h.step(v, (x) => (x.paused = true));
    h.step(v, (x) => (x.error = { code: 3 }));
    expect(h.of("loading").map((e) => e.on)).toEqual([true, false]);
    expect(h.of("rate")).toMatchObject([{ from: 1, to: 1.1 }]);
    expect(h.of("paused")).toMatchObject([{ hidden: true }]);
    expect(h.of("mediaError")).toMatchObject([{ code: 3 }]);
  });

  test("brief: seconds behind the end of the seekable range and buffered ahead of the playhead", () => {
    const h = harness();
    const v = new FakeVideo();
    v.currentTime = 20;
    v.buffered = ranges([[0, 25]]);
    expect(h.metrics.brief(h.metrics.read(v, h.doc))).toEqual({
      element: 1, readyState: 4, networkState: 1, paused: false, hidden: false, loading: false, behind: 10, ahead: 5, ranges: 1,
    });
    expect(h.metrics.brief(h.metrics.read(null, h.doc))).toEqual({ element: null, hidden: false });
  });
});
