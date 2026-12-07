// e2e/break_metrics.py gives e2e/soak_report.py its per-break measures from a soak's recordings. Here each function
// runs on hand-made records (times in ms as the recorder writes them, a break from 1000 s to 1060 s or 1090 s) through
// the module's JSON entry point; Python is what the level 2 and 3 tools already need.
import { describe, expect, test } from "bun:test";
import { join } from "path";

const PYTHON = Bun.which("python3") ?? Bun.which("python");

const run = (fn: string, args: unknown[]) => {
  const out = Bun.spawnSync([PYTHON!, join(import.meta.dir, "break_metrics.py")], { stdin: Buffer.from(JSON.stringify({ fn, args })) });
  if (out.exitCode !== 0) throw new Error(out.stderr.toString());
  return JSON.parse(out.stdout.toString());
};

const ms = (seconds: number) => seconds * 1000;

describe.skipIf(!PYTHON)("break metrics", () => {
  test("playback: seconds still in and after the break, freezes, the frozen picture, picture, reloads, hidden, loading, behind live, 4 s after", () => {
    const metrics = [
      { wall: ms(1001), type: "picture", from: 720, to: 360 },
      { wall: ms(1010), type: "freeze", where: "gap", ahead: 0.1, next: 2.1, currentTime: 9.9, height: 360, readyState: 2, networkState: 2,
        ranges: [[0, 10], [12, 30]], moreRanges: 0, frames: { total: 900, dropped: 3, corrupted: 0 }, error: null, hidden: false, loading: true },
      { wall: ms(1010), type: "loading", on: true },
      { wall: ms(1028), type: "freezeEnd", seconds: 18, how: "moving", frames: 0 },
      { wall: ms(1028), type: "loading", on: false },
      { wall: ms(1030), type: "element", from: 1, to: 2, currentTime: 0 },
      { wall: ms(1040), type: "hidden", on: true },
      { wall: ms(1045), type: "hidden", on: false },
      { wall: ms(1055), type: "freeze", where: "starved", ahead: 0, next: null },
      { wall: ms(1062), type: "wedge", height: 360, readyState: 4, where: "low", ahead: 2 },
      { wall: ms(1068), type: "wedgeEnd", seconds: 6, how: "frames", advanced: 6, frames: 1 },
      { wall: ms(1070), type: "freezeEnd", seconds: 15, how: "moving", frames: 30 },
      { wall: ms(1200), type: "jump", from: 1, to: 20, seconds: 18 },
    ];
    const player = [
      { wall: ms(1000), element: 1, currentTime: 0, videoTotal: 0, behind: 2, latency: 1.5 },
      { wall: ms(1030), element: 2, currentTime: 0, videoTotal: 0, behind: 9.5, latency: 8 },
      { wall: ms(1060), element: 2, currentTime: 50, videoTotal: 1000, behind: 3.2, latency: 3, readyState: 4, size: "640x360", paused: false },
      { wall: ms(1064), element: 2, currentTime: 54, videoTotal: 1240, behind: 3.1, latency: 2.9, readyState: 4, size: "1280x720", paused: false },
    ];
    const p = run("playback", [metrics, player, 1000, 1060]);
    expect(p).toMatchObject({ breakSeconds: 60, stalledSeconds: 23, stalledAfterSeconds: 10, loadingSeconds: 18, hiddenSeconds: 5 });
    expect(p.freezes).toHaveLength(2);
    expect(p.freezes[0]).toMatchObject({ at: "10.0 s in", seconds: 18, how: "moving", where: "gap", ahead: 0.1, next: 2.1, framesDuring: 0,
      ranges: [[0, 10], [12, 30]], frames: { total: 900, dropped: 3, corrupted: 0 } });
    expect(p.freezes[1]).toMatchObject({ at: "55.0 s in", seconds: 15, where: "starved", framesDuring: 30 });
    expect(p.wedges).toEqual([{ at: "+2.0 s after", seconds: 6, how: "frames", advanced: 6, frames: 1, height: 360, readyState: 4, where: "low", ahead: 2 }]);
    expect(p.pictures).toEqual([{ at: "1.0 s in", from: 720, to: 360 }]);
    expect(p.reloads).toEqual([{ at: "30.0 s in", to: 2 }]);
    expect(p.jumps).toEqual([]);
    expect(p.behind).toEqual({ start: 2, end: 3.2, after10: null, after30: null, after60: null, max: 9.5 });
    expect(p.latency.max).toBe(8);
    expect(p.afterBreak).toEqual({ seconds: 4, advanced: 4, frames: 240, readyState: 4, size: "1280x720", paused: false });
  });

  test("playback: a freeze still open at the last record counts up to it", () => {
    const p = run("playback", [[{ wall: ms(1050), type: "freeze", where: "stuck" }, { wall: ms(1058), type: "hidden", on: false }], [], 1000, 1060]);
    expect(p.stalledSeconds).toBe(8);
    expect(p.freezes[0]).toMatchObject({ seconds: null, how: "not ended", where: "stuck" });
  });

  test("server story: the ad block held after the newest segment is live again, the end against the declared ends, the pod", () => {
    const first = { _start: 998, DURATION: "30.0", "X-TV-TWITCH-AD-POD-POSITION": "0", "X-TV-TWITCH-AD-POD-LENGTH": "2", "X-TV-TWITCH-AD-POD-FILLED-DURATION": "60.0" };
    const second = { _start: 1028, DURATION: "30.0", "X-TV-TWITCH-AD-POD-POSITION": "1", "X-TV-TWITCH-AD-POD-LENGTH": "2" };
    const polls = [
      { wall: 1000, ads: 0, order: "LLLL", stitched: [first] },
      { wall: 1002, ads: 2, order: "LLAA", stitched: [first] },
      { wall: 1030, ads: 4, order: "AAAA", stitched: [first, second] },
      { wall: 1060, ads: 3, order: "AAAL", stitched: [second] },
      { wall: 1062, ads: 2, order: "AALL", stitched: [second] },
      { wall: 1088, ads: 1, order: "ALLL", stitched: [] },
    ];
    expect(run("server_story", [polls, 1000, 1090, 1002.5])).toEqual({
      adsFrom: "2.0 s in", liveAgain: "60.0 s in", adPollsAfterLive: 3, heldSeconds: 30, pastDeclaredEnd: 32, pastPodEnd: 32,
      podLength: 2, adsMarked: 2, markedAt: ["0.0 s in", "30.0 s in"], detected: 0.5,
    });
  });

  test("backups: clean after ads on a new token (fresh) or on the same session, the types given to the player, blank segments, tokens", () => {
    const events = [
      { type: "backupTried", playerType: "site", outcome: "ads", at: ms(1001) },
      { type: "backupTried", playerType: "picture-by-picture", outcome: "ads", at: ms(1001.5) },
      { type: "blankInserted", count: 2, at: ms(1002) },
      { type: "backupTried", playerType: "site@android", outcome: "ads", at: ms(1002) },
      { type: "backupTried", playerType: "site@android", outcome: "behind", at: ms(1004) },
      { type: "backupTried", playerType: "site", outcome: "clean", at: ms(1005) },
      { type: "backupTried", playerType: "picture-by-picture", outcome: "clean", at: ms(1006) },
      { type: "backupUsed", playerType: "picture-by-picture", quality: "360p", at: ms(1006) },
      { type: "backupUsed", playerType: "picture-by-picture", quality: "360p", at: ms(1008) },
      { type: "backupUsed", playerType: "site", quality: "720p60", at: ms(1010) },
      { type: "segmentsReplaced", count: 3, at: ms(1010) },
      { type: "backupTried", playerType: "site", outcome: "ads", at: ms(2000) },
    ];
    const tokens = [[1003, "site"], [1003, "site@android"], [1500, "site"]];
    const b = run("backups", [events, tokens, 1000, 1060]);
    expect(b.types.site).toEqual({ tries: 2, ads: 1, clean: 1, other: {}, firstClean: "5.0 s in", cleanAfterAds: [{ at: "5.0 s in", session: "fresh" }] });
    expect(b.types["picture-by-picture"].cleanAfterAds).toEqual([{ at: "6.0 s in", session: "same" }]);
    expect(b.types["site@android"]).toEqual({ tries: 2, ads: 1, clean: 0, other: { behind: 1 }, firstClean: null, cleanAfterAds: [] });
    expect(b).toMatchObject({
      allAds: false, blankSegments: 2, segmentsReplaced: 3, tokens: { site: 1, "site@android": 1 },
      served: [{ at: "6.0 s in", playerType: "picture-by-picture", quality: "360p" }, { at: "10.0 s in", playerType: "site", quality: "720p60" }],
    });
    const none = run("backups", [[{ type: "backupTried", playerType: "site", outcome: "ads", at: ms(1001) }], [], 1000, 1060]);
    expect(none.allAds).toBe(true);
    expect(run("backups", [[], [], 1000, 1060]).allAds).toBeNull();
  });

  test("restarts: the playhead and frames 3 s and 6 s after each restart Purple asked", () => {
    const events = [{ type: "segmentRepeat", count: 1, at: ms(1061) }, { type: "backupUsed", at: ms(1061) }];
    const player = [
      { wall: ms(1061), element: 1, currentTime: 60, videoTotal: 500 },
      { wall: ms(1064), element: 1, currentTime: 2.5, videoTotal: 600, readyState: 4, size: "1280x720", paused: false },
      { wall: ms(1067), element: 2, currentTime: 0.4 },
    ];
    expect(run("restarts", [events, player, 1000, 1060])).toEqual([{
      at: "+1.0 s after", type: "segmentRepeat",
      after3: { seconds: 3, advanced: -57.5, frames: 100, readyState: 4, size: "1280x720", paused: false },
      after6: { seconds: 6, newElement: true, currentTime: 0.4 },
    }]);
  });
});
