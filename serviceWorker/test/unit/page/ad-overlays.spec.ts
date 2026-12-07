// F-48 (T-852): Twitch's stream display ad and the video ads outside the player hidden, the video ads muted and paused
// (the reference script's hideTwitchAdOverlays and getIndependentVideoAdLabel, #249).
import { describe, expect, test } from "bun:test";
import { adLabel, hideAdOverlays, installAdOverlayHiding, isAdVideo, SDA_MARK, TICK_MS, VIDEO_MARK } from "../../../src/page/ad-overlays";
import { FakeClock } from "../../harness/clock";

class Style {
  props = new Map<string, string>();
  setProperty(name: string, value: string, priority?: string) {
    this.props.set(name, priority ? `${value} !${priority}` : value);
  }
  removeProperty(name: string) {
    this.props.delete(name);
  }
}

const element = () => ({ dataset: {} as Record<string, string | undefined>, style: new Style() });

const videoEl = (options: { currentSrc?: string; src?: string; label?: string; labelledby?: string; siblings?: any[]; sources?: string[] } = {}) => {
  const v: any = {
    ...element(),
    currentSrc: options.currentSrc ?? "",
    muted: false,
    paused: false,
    pause() {
      this.paused = true;
    },
    getAttribute: (name: string) => (name === "src" ? options.src ?? null : name === "aria-label" ? options.label ?? null : name === "aria-labelledby" ? options.labelledby ?? null : null),
    getElementsByTagName: (tag: string) => (tag === "source" ? (options.sources ?? []).map((src) => ({ getAttribute: () => src })) : []),
    parentElement: options.siblings ? { children: options.siblings } : null,
  };
  return v;
};

const page = (sda: any[], videos: any[]) => ({
  querySelectorAll: (selector: string) => (selector === "video" ? videos : selector.includes("sda-wrapper") ? sda : []),
  location: { href: "https://www.twitch.tv/channel-a" },
});

describe("isAdVideo", () => {
  test("a source on Amazon's ad CDN: an ad, by currentSrc, src or a <source> child", () => {
    expect(isAdVideo(videoEl({ currentSrc: "https://m.media-amazon.com/images/S/vse-vms/ad.mp4" }), null)).toBe(true);
    expect(isAdVideo(videoEl({ src: "https://m.media-amazon.com/ad.mp4" }), null)).toBe(true);
    expect(isAdVideo(videoEl({ sources: ["https://m.media-amazon.com/ad.mp4"] }), null)).toBe(true);
  });

  test("the player's <video> (blob:, MediaSource) and the primary element: never", () => {
    const player = videoEl({ currentSrc: "blob:https://www.twitch.tv/1234" });
    expect(isAdVideo(player, null)).toBe(false);
    const primary = videoEl({ currentSrc: "https://m.media-amazon.com/ad.mp4" });
    expect(isAdVideo(primary, primary)).toBe(false);
  });

  test("an ad label on a source not Twitch's, with the player known: an ad; Twitch's hosts or no player known: not", () => {
    const player = videoEl({ currentSrc: "blob:x" });
    expect(isAdVideo(videoEl({ currentSrc: "https://ads.example.com/a.mp4", label: "Video Advertisement" }), player)).toBe(true);
    expect(isAdVideo(videoEl({ currentSrc: "https://ads.example.com/a.mp4", label: "This advertisement is from..." }), player)).toBe(true);
    expect(isAdVideo(videoEl({ currentSrc: "https://clips-media-assets2.twitch.tv/a.mp4", label: "video advertisement" }), player)).toBe(false);
    expect(isAdVideo(videoEl({ currentSrc: "https://d1m7jfoe9zdc1j.cloudfront.net/x.ttvnw.net/a.mp4" }), player)).toBe(false);
    expect(isAdVideo(videoEl({ currentSrc: "https://ads.example.com/a.mp4", label: "video advertisement" }), null)).toBe(false);
    expect(isAdVideo(videoEl({ currentSrc: "https://ads.example.com/a.mp4" }), player)).toBe(false);
  });

  test("adLabel: aria-label, or a hidden sibling named by aria-labelledby", () => {
    expect(adLabel(videoEl({ label: " video advertisement " }))).toBe("video advertisement");
    expect(adLabel(videoEl({ labelledby: "ad-1", siblings: [{ id: "ad-1", hidden: true }] }))).toBe("labelledby=ad-1");
    expect(adLabel(videoEl({ labelledby: "ad-1", siblings: [{ id: "ad-1", hidden: false }] }))).toBe("");
    expect(adLabel(videoEl({ label: "Live stream" }))).toBe("");
  });
});

describe("hideAdOverlays", () => {
  test("the stream display ad and the video ads hidden (the video ads muted and paused), the player left alone", () => {
    const sda = element();
    const ad = videoEl({ currentSrc: "https://m.media-amazon.com/ad.mp4" });
    const player = videoEl({ currentSrc: "blob:x" });
    const found = hideAdOverlays(page([sda], [player, ad]), player);
    expect(found).toEqual({ sda: 1, videos: [ad] });
    expect(sda.style.props.get("display")).toBe("none !important");
    expect(sda.dataset[SDA_MARK]).toBe("1");
    expect(ad.style.props.get("display")).toBe("none !important");
    expect([ad.muted, ad.paused, ad.dataset[VIDEO_MARK]]).toEqual([true, true, "1"]);
    expect(player.style.props.size).toBe(0);
    expect(player.muted).toBe(false);
  });

  test("again on the next pass when a render dropped the style, told only the first time", () => {
    const sda = element();
    const doc = page([sda], []);
    hideAdOverlays(doc, null);
    sda.style.removeProperty("display");
    expect(hideAdOverlays(doc, null)).toEqual({ sda: 0, videos: [] });
    expect(sda.style.props.get("display")).toBe("none !important");
  });

  test("a <video> Twitch hands other content: shown and unmuted; the setting off shows everything Purple hid", () => {
    const ad = videoEl({ currentSrc: "https://m.media-amazon.com/ad.mp4" });
    const sda = element();
    const doc = page([sda], [ad]);
    hideAdOverlays(doc, null);
    ad.currentSrc = "blob:y";
    hideAdOverlays(doc, null);
    expect([ad.style.props.has("display"), ad.muted, ad.dataset[VIDEO_MARK]]).toEqual([false, false, undefined]);
    hideAdOverlays(doc, null, false);
    expect([sda.style.props.has("display"), sda.dataset[SDA_MARK]]).toEqual([false, undefined]);
  });

  test(`installAdOverlayHiding: every ${TICK_MS} ms; a page that throws does not reach it; without timers: false`, () => {
    const clock = new FakeClock();
    const sda = element();
    const told: number[] = [];
    let broken = false;
    const doc = { querySelectorAll: (selector: string) => { if (broken) throw new Error("x"); return selector === "video" ? [] : [sda]; } };
    expect(installAdOverlayHiding({ document: doc, timers: clock }, () => null, () => true, (found) => told.push(found.sda))).toBe(true);
    clock.advance(TICK_MS);
    expect(told).toEqual([1]);
    broken = true;
    expect(() => clock.advance(TICK_MS)).not.toThrow();
    expect(installAdOverlayHiding({ document: doc }, () => null, () => true, () => {})).toBe(false);
  });
});
