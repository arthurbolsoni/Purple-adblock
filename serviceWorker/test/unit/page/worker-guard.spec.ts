// F-56 (T-857): window.Worker kept as Purple's against a later Twitch worker hook (worker-guard.ts)
import { describe, expect, test } from "bun:test";
import { buildsOn, guardWorker, judgeWorker, type GuardOutcome } from "../../../src/page/worker-guard";

class PageWorker {
  constructor(public url: string) {}
  postMessage(message: unknown) {
    return ["page", message];
  }
}

const purpleClass = () =>
  class Purple extends PageWorker {
    constructor(url: string) {
      super("purple:" + url);
    }
    postMessage(message: unknown) {
      return ["purple", super.postMessage(message)];
    }
  };

const setup = (enabled = true) => {
  const Purple = purpleClass();
  const win: any = { Worker: Purple };
  const outcomes: GuardOutcome[] = [];
  expect(guardWorker(win, Purple, PageWorker, () => enabled, (outcome) => outcomes.push(outcome))).toBe(true);
  return { win, Purple, outcomes };
};

describe("worker guard", () => {
  test("a class built on Purple's: taken, both run", () => {
    const { win, Purple, outcomes } = setup();
    const Base = win.Worker;
    class Other extends Base {
      postMessage(message: unknown) {
        return ["other", super.postMessage(message)];
      }
    }
    win.Worker = Other;
    expect(win.Worker).toBe(Other);
    expect(outcomes).toEqual(["chained"]);
    expect(buildsOn(Other, Purple)).toBe(true);
    const worker = new win.Worker("w.js");
    expect(worker.url).toBe("purple:w.js");
    expect(worker.postMessage(1)).toEqual(["other", ["purple", ["page", 1]]]);
  });

  test("TwitchNoSub's class on another Worker: put on top of Purple's, its prototype too, and taken", () => {
    const { win, outcomes } = setup();
    class NoSub extends PageWorker {
      variant = "isVariantA";
      postMessage(message: unknown) {
        return ["nosub", super.postMessage(message)];
      }
    }
    win.Worker = NoSub;
    expect(win.Worker).toBe(NoSub);
    expect(outcomes).toEqual(["reinserted"]);
    const worker = new win.Worker("w.js");
    expect(worker.url).toBe("purple:w.js");
    expect(worker.postMessage(2)).toEqual(["nosub", ["purple", ["page", 2]]]);
  });

  test("another class whose source names Twitch: refused, Purple's stays; off: taken", () => {
    const { win, Purple, outcomes } = setup();
    class OtherBlocker extends PageWorker {
      constructor(url: string) {
        super(url.includes("twitch") ? url : url);
      }
    }
    win.Worker = OtherBlocker;
    expect(win.Worker).toBe(Purple);
    expect(outcomes).toEqual(["refused"]);

    const off = setup(false);
    off.win.Worker = OtherBlocker;
    expect(off.win.Worker).toBe(OtherBlocker);
    expect(off.outcomes).toEqual(["replaced"]);
  });

  test("anything else: taken", () => {
    const { win, outcomes } = setup();
    class Plain extends PageWorker {}
    win.Worker = Plain;
    expect(win.Worker).toBe(Plain);
    win.Worker = undefined;
    expect(win.Worker).toBeUndefined();
    expect(outcomes).toEqual(["replaced", "replaced"]);
  });

  test("the getter and setter go through `mask`", () => {
    const Purple = purpleClass();
    const win: any = { Worker: Purple };
    const masked: string[] = [];
    guardWorker(win, Purple, PageWorker, () => true, () => {}, (fn, name) => (masked.push(name), fn));
    expect(masked).toEqual(["get Worker", "set Worker"]);
    expect(win.Worker).toBe(Purple);
  });

  test("judgeWorker on Purple itself: chained", () => {
    const Purple = purpleClass();
    expect(judgeWorker(Purple, Purple, PageWorker)).toBe("chained");
  });
});
