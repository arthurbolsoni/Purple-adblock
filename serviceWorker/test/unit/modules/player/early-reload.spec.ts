// F-54 (T-855): the player reloaded after polls with only blank segments (early-reload.ts)
import { describe, expect, test } from "bun:test";
import { EARLY_RELOAD_POLLS, EarlyReload, RELOAD_SETTLE_MS, podLength, type EarlyReloadPoll } from "../../../../src/modules/player/early-reload";

const blank = (o: Partial<EarlyReloadPoll> = {}): EarlyReloadPoll => ({ allBlank: true, allAds: false, pods: 1, threshold: EARLY_RELOAD_POLLS, lastReloadAt: -Infinity, now: 100_000, ...o });
const polls = (reload: EarlyReload, n: number, o: Partial<EarlyReloadPoll> = {}) => Array.from({ length: n }, () => reload.poll(blank(o)));

describe("EarlyReload", () => {
  test(`${EARLY_RELOAD_POLLS} polls with only blank segments: one reload, at the last one; one per ad of the pod`, () => {
    expect(polls(new EarlyReload(), 7)).toEqual([false, false, true, false, false, false, false]);
    expect(polls(new EarlyReload(), 7, { pods: 2 })).toEqual([false, false, true, false, false, true, false]);
  });

  test("a poll with live segments, or one that fed the player, starts the count again", () => {
    const reload = new EarlyReload();
    expect(polls(reload, 2)).toEqual([false, false]);
    expect(reload.poll(blank({ allBlank: false }))).toBe(false);
    expect(polls(reload, 2)).toEqual([false, false]);
    reload.fed();
    expect(polls(reload, 3)).toEqual([false, false, true]);
  });

  test("not when every backup type had ads, not with the threshold at 0, not within the settle time of a reload", () => {
    expect(polls(new EarlyReload(), 6, { allAds: true })).not.toContain(true);
    expect(polls(new EarlyReload(), 6, { threshold: 0 })).not.toContain(true);
    expect(polls(new EarlyReload(), 6, { lastReloadAt: 100_000 - RELOAD_SETTLE_MS + 1 })).not.toContain(true);
    expect(polls(new EarlyReload(), 3, { lastReloadAt: 100_000 - RELOAD_SETTLE_MS })).toEqual([false, false, true]);
  });

  test("a new break gets its own reloads", () => {
    const reload = new EarlyReload();
    expect(polls(reload, 6)).toEqual([false, false, true, false, false, false]);
    reload.breakOver();
    expect(polls(reload, 3)).toEqual([false, false, true]);
  });

  test("podLength: the largest X-TV-TWITCH-AD-POD-LENGTH, 1 without one", () => {
    expect(podLength("#EXTM3U\n#EXTINF:2.000,live\na.ts")).toBe(1);
    expect(podLength('#EXT-X-DATERANGE:ID="a",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-LENGTH="3",X-TV-TWITCH-AD-POD-POSITION="0"\n#EXT-X-DATERANGE:ID="b",X-TV-TWITCH-AD-POD-LENGTH="2"')).toBe(3);
  });
});
