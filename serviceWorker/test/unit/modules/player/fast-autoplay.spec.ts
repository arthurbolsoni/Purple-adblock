// F-53 (T-854): autoplay first at the break after one only autoplay served (fast-autoplay.ts)
import { describe, expect, test } from "bun:test";
import { ESCAPE_TYPES, FastAutoplay, REPROBE_BREAKS, isAutoplayType } from "../../../../src/modules/player/fast-autoplay";

const ORDER = ["site", "channel_home_live", "dashboard", "popout", "embed", "autoplay~anon", "autoplay"];
const SOURCE = ORDER.filter((type) => !isAutoplayType(type));

// one break: every source type had ads (or `withAds` of them), `served` given to the player
const breakOf = (fast: FastAutoplay, served: string[], withAds: string[] = SOURCE, enabled = true) => {
  const order = fast.order(ORDER, enabled);
  for (const type of withAds) fast.hadAds(type);
  for (const type of served) fast.servedType(type);
  fast.breakOver();
  return order;
};

describe("FastAutoplay", () => {
  test("autoplay types: any platform, with or without Authorization", () => {
    expect(["autoplay", "autoplay~anon", "autoplay@android"].every(isAutoplayType)).toBe(true);
    expect(["site", "picture-by-picture", "site@ps4"].some(isAutoplayType)).toBe(false);
  });

  test("a break only autoplay served after every source type had ads: the next break starts with autoplay, in its order", () => {
    const fast = new FastAutoplay();
    expect(breakOf(fast, ["autoplay~anon"])).toEqual(ORDER);
    expect(fast.armed).toBe(true);
    expect(breakOf(fast, ["autoplay~anon"])).toEqual(["autoplay~anon", "autoplay", ...SOURCE]);
  });

  test(`fewer than ${ESCAPE_TYPES} source types with ads: no change`, () => {
    const fast = new FastAutoplay();
    breakOf(fast, ["autoplay"], SOURCE.slice(0, ESCAPE_TYPES - 1));
    expect(fast.armed).toBe(false);
    expect(breakOf(fast, ["autoplay"])).toEqual(ORDER);
  });

  test("a source type served at a break: the next one uses the normal order", () => {
    const fast = new FastAutoplay();
    breakOf(fast, ["autoplay"]);
    expect(breakOf(fast, ["autoplay", "dashboard"])).toEqual(["autoplay~anon", "autoplay", ...SOURCE]);
    expect(fast.armed).toBe(false);
    expect(breakOf(fast, ["dashboard"])).toEqual(ORDER);
  });

  test(`after ${REPROBE_BREAKS} breaks served by autoplay tried first, one break in the normal order`, () => {
    const fast = new FastAutoplay();
    breakOf(fast, ["autoplay"]);
    const orders = Array.from({ length: REPROBE_BREAKS + 2 }, () => breakOf(fast, ["autoplay"], [])[0]);
    expect(orders).toEqual([...Array(REPROBE_BREAKS).fill("autoplay~anon"), "site", "autoplay~anon"]);
  });

  test("off: the normal order, and a break with nothing served changes nothing", () => {
    const fast = new FastAutoplay();
    breakOf(fast, ["autoplay"]);
    expect(breakOf(fast, [], SOURCE, false)).toEqual(ORDER);
    expect(fast.armed).toBe(true);
    expect(breakOf(fast, ["autoplay"])[0]).toBe("autoplay~anon");
  });

  test("the order is decided at the first poll of a break", () => {
    const fast = new FastAutoplay();
    breakOf(fast, ["autoplay"]);
    expect(fast.order(ORDER, true)[0]).toBe("autoplay~anon");
    expect(fast.order(ORDER, true)[0]).toBe("autoplay~anon");
    expect(fast.order(["site", "popout"], true)).toEqual(["site", "popout"]);
  });
});
