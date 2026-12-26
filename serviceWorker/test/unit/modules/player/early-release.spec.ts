// F-38, F-39 (T-849): the ad block Twitch holds after a break's stitched ads, released early (early-release.ts), and
// what Player gives the player across the polls of such a break.
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { liveMarkerOver, liveResumeAt, releaseHeldAds } from "../../../../src/modules/player/early-release";
import { detectAds } from "../../../../src/modules/player/ad-detector";
import { readSegments } from "../../../../src/modules/player/segments";
import { Player } from "../../../../src/modules/player/player";
import { StreamType } from "../../../../src/modules/stream/interface/stream.enum";
import { fixture } from "../../../harness/fixtures";

const HELD = fixture("m3u8/media-held-block.m3u8");
const AFTER = fixture("m3u8/media-after-release.m3u8");

const tag = (text: string, name: string) => {
  const line = text.split("\n").find((l) => l.startsWith(name));
  return line == null ? null : line.slice(name.length);
};
const uris = (text: string) => {
  const lines = text.split("\n");
  return readSegments(lines).map((segment) => lines[segment.uri].trim());
};
// the number each segment URI is listed under
const numbers = (text: string) => {
  const first = Number(tag(text, "#EXT-X-MEDIA-SEQUENCE:"));
  return new Map(uris(text).map((uri, index) => [uri, first + index]));
};

const T0 = Date.parse("2026-12-06T12:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

// A page playlist of a stitched midroll as Twitch holds it (B-060, B-066): MEDIA-SEQUENCE frozen at the first of `ads`
// ad segments of 2 s, then `live` live segments numbered from `live0` by an EXT-X-TWITCH-LIVE-SEQUENCE after the
// DISCONTINUITY. `marker`: the "live" twitch-stream-source at the ad's end is in the window. `fmp4`: an EXT-X-MAP for the
// ads and another for the live segments.
const held = (o: { seq?: number; ads?: number; live?: number; live0?: number; marker?: boolean; start?: number; fmp4?: boolean; liveMap?: boolean } = {}) => {
  const { seq = 100, ads = 5, live = 2, live0 = 500, marker = true, start = 0, fmp4 = false, liveMap = true } = o;
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:6",
    `#EXT-X-MEDIA-SEQUENCE:${seq}`,
    "#EXT-X-TWITCH-ELAPSED-SECS:1000.000",
    `#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${at(start)}",DURATION=${(ads * 2).toFixed(3)},X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`,
    `#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="${at(start)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="Amazon|AD_ID"`,
    `#EXT-X-DATERANGE:ID="trigger-1",CLASS="twitch-trigger",START-DATE="${at(start - 60)}",END-ON-NEXT=YES`,
    `#EXT-X-DATERANGE:ID="quartile-1-0",CLASS="twitch-ad-quartile",START-DATE="${at(start)}",DURATION=2.000,X-TV-TWITCH-AD-QUARTILE="0"`,
  ];
  lines.push("#EXT-X-DISCONTINUITY");
  if (fmp4) lines.push('#EXT-X-MAP:URI="https://seg.example/init-ad.mp4"');
  for (let i = 0; i < ads; i++) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${at(start + i * 2)}`, "#EXTINF:2.000,Amazon|AD_ID", `https://seg.example/ad-${seq + i}.ts`);
  const end = start + ads * 2;
  if (marker) lines.push(`#EXT-X-DATERANGE:ID="source-2",CLASS="twitch-stream-source",START-DATE="${at(end)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"`);
  lines.push("#EXT-X-DISCONTINUITY");
  if (fmp4 && liveMap) lines.push('#EXT-X-MAP:URI="https://seg.example/init-live.mp4"');
  lines.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${live0}`);
  for (let j = 0; j < live; j++) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${at(end + j * 2)}`, "#EXTINF:2.000,live", `https://seg.example/live-${live0 + j}.ts`);
  return lines.join("\n");
};

describe("F-38: the playlist without the held ad block", () => {
  test("the live marker of a held block, recorded on twitch.tv", () => {
    expect(liveResumeAt(HELD)).toBe(Date.parse("2026-11-28T00:18:36.723Z"));
    // no live source after the last stitched ad: the ad is not over
    expect(liveResumeAt(fixture("m3u8/media-ssai-preroll.m3u8"))).toBe(0);
    expect(liveResumeAt(fixture("m3u8/media-live-ts.m3u8"))).toBe(0);
  });

  test("released as Twitch released it: the same segments under the same numbers and live numbers", () => {
    const release = releaseHeldAds(HELD, 2)!;
    expect(release).not.toBeNull();
    expect(release.dropped).toBe(16);
    expect(release.seconds).toBe(30.231);
    expect(release.held).toEqual(uris(HELD).slice(0, 16));
    expect(release.mark).toBe(Date.parse("2026-11-28T00:18:36.723Z"));
    const text = release.text;
    expect(detectAds(text).adSegments).toEqual([]);
    expect(tag(text, "#EXT-X-MEDIA-SEQUENCE:")).toBe("66");
    expect(tag(text, "#EXT-X-TWITCH-LIVE-SEQUENCE:")).toBe("13837");
    expect(tag(text, "#EXT-X-TWITCH-ELAPSED-SECS:")).toBe("27674.462");
    expect(text).not.toContain("twitch-stitched-ad");
    expect(text).not.toContain("twitch-ad-quartile");
    expect(text).not.toContain('X-TV-TWITCH-STREAM-SOURCE="Amazon');
    expect(text).not.toContain("#EXT-X-DISCONTINUITY");
    expect(text).toContain('X-TV-TWITCH-STREAM-SOURCE="live"');
    expect(text).toContain('CLASS="twitch-trigger"');
    expect(text).toContain('CLASS="twitch-maf-ad"');
    expect(text.split("\n").filter((line) => line.startsWith("#EXT-X-TWITCH-PREFETCH:"))).toHaveLength(2);
    // Twitch's own playlist after the block (one poll later): every segment both list, under the same number, and the
    // same live number (EXT-X-TWITCH-LIVE-SEQUENCE + index)
    const ours = numbers(text);
    const theirs = numbers(AFTER);
    const common = [...ours.keys()].filter((uri) => theirs.has(uri));
    expect(common.length).toBe(14);
    for (const uri of common) expect(ours.get(uri)).toBe(theirs.get(uri)!);
    const live = (t: string, uri: string) => Number(tag(t, "#EXT-X-TWITCH-LIVE-SEQUENCE:")) + numbers(t).get(uri)! - Number(tag(t, "#EXT-X-MEDIA-SEQUENCE:"));
    for (const uri of common) expect(live(text, uri)).toBe(live(AFTER, uri));
    // EXT-X-TWITCH-ELAPSED-SECS: 2 s more per segment Twitch dropped since
    const moved = Number(tag(AFTER, "#EXT-X-MEDIA-SEQUENCE:")) - 66;
    expect(Number(tag(AFTER, "#EXT-X-TWITCH-ELAPSED-SECS:"))).toBeCloseTo(27674.462 + moved * 2, 3);
  });

  test("every line of the released playlist is a line of Twitch's, but the edited header tags (rule 3)", () => {
    const text = releaseHeldAds(HELD, 2)!.text;
    const original = new Set(HELD.split("\n"));
    const edited = text.split("\n").filter((line) => !original.has(line));
    expect(edited.map((line) => line.split(":")[0])).toEqual(["#EXT-X-MEDIA-SEQUENCE", "#EXT-X-TWITCH-ELAPSED-SECS"]);
    // EXT-X-TWITCH-LIVE-SEQUENCE moved to the header, as in Twitch's playlist after the block
    const lines = text.split("\n");
    expect(lines.findIndex((line) => line.startsWith("#EXT-X-TWITCH-LIVE-SEQUENCE:"))).toBe(lines.findIndex((line) => line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) + 1);
  });

  test("nothing to release: fewer live segments than asked, no marker, no ad before the live run, no MEDIA-SEQUENCE", () => {
    expect(releaseHeldAds(held({ live: 1 }), 2)).toBeNull();
    expect(releaseHeldAds(held({ live: 0 }), 1)).toBeNull();
    expect(releaseHeldAds(held({ marker: false }), 2)).toBeNull();
    expect(releaseHeldAds(fixture("m3u8/media-live-ts.m3u8"), 2)).toBeNull();
    expect(releaseHeldAds(held().replace(/#EXT-X-MEDIA-SEQUENCE:\d+\n/, ""), 2)).toBeNull();
    expect(releaseHeldAds(held({ live: 3 }), 2)).not.toBeNull();
  });

  test("with the mark of an earlier poll: released once the marker left the window, not when a new ad starts", () => {
    const first = releaseHeldAds(held(), 2)!;
    expect(releaseHeldAds(held({ marker: false, live: 3 }), 2, first.mark)).not.toBeNull();
    // a stitched ad starting after the marker: a new break
    const later = held({ marker: false, live: 3 }).replace(`START-DATE="${at(0)}",DURATION`, `START-DATE="${at(30)}",DURATION`);
    expect(releaseHeldAds(later, 2, first.mark)).toBeNull();
  });

  test("the live number of the first kept segment from a header tag that counts the ad segments too (B-060)", () => {
    // the tag in the header names the first live segment; the ad segments before it take no live number
    const text = held({ live: 3 }).replace("#EXT-X-TWITCH-LIVE-SEQUENCE:500\n", "").replace("#EXT-X-MEDIA-SEQUENCE:100", "#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-TWITCH-LIVE-SEQUENCE:500");
    const release = releaseHeldAds(text, 2)!;
    expect(tag(release.text, "#EXT-X-MEDIA-SEQUENCE:")).toBe("105");
    expect(tag(release.text, "#EXT-X-TWITCH-LIVE-SEQUENCE:")).toBe("500");
    expect(release.text.split("\n").filter((line) => line.startsWith("#EXT-X-TWITCH-LIVE-SEQUENCE:"))).toHaveLength(1);
  });

  test("live segments before the ad block go too, and the live number counts them", () => {
    // 2 live segments (498, 499) still at the front, then the ads, then 2 live ones
    const text = held()
      .replace("#EXT-X-MEDIA-SEQUENCE:100", "#EXT-X-MEDIA-SEQUENCE:98\n#EXT-X-TWITCH-LIVE-SEQUENCE:498")
      .replace("#EXT-X-DISCONTINUITY\n", `#EXT-X-PROGRAM-DATE-TIME:${at(-4)}\n#EXTINF:2.000,live\nhttps://seg.example/live-498.ts\n#EXT-X-PROGRAM-DATE-TIME:${at(-2)}\n#EXTINF:2.000,live\nhttps://seg.example/live-499.ts\n#EXT-X-DISCONTINUITY\n`)
      .replace("#EXT-X-TWITCH-LIVE-SEQUENCE:500\n", "");
    const release = releaseHeldAds(text, 2)!;
    expect(release.dropped).toBe(7);
    expect(release.held).toHaveLength(5);
    expect(tag(release.text, "#EXT-X-MEDIA-SEQUENCE:")).toBe("105");
    expect(tag(release.text, "#EXT-X-TWITCH-LIVE-SEQUENCE:")).toBe("500");
    expect(uris(release.text)).toEqual(["https://seg.example/live-500.ts", "https://seg.example/live-501.ts"]);
  });

  test("fMP4: the live segments' EXT-X-MAP stays; the ads' goes when the live ones have their own", () => {
    const own = releaseHeldAds(held({ fmp4: true }), 2)!.text;
    expect(own).toContain("init-live.mp4");
    expect(own).not.toContain("init-ad.mp4");
    // one EXT-X-MAP for all: the one in force at the first live segment is kept
    const shared = releaseHeldAds(held({ fmp4: true, liveMap: false }), 2)!.text;
    expect(shared).toContain("init-ad.mp4");
    expect(shared.indexOf("init-ad.mp4")).toBeLessThan(shared.indexOf("live-500.ts"));
    // an EXT-X-MAP in the header that only the ads use goes too
    const header = held({ fmp4: true }).replace('#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="https://seg.example/init-ad.mp4"', '#EXT-X-MAP:URI="https://seg.example/init-ad.mp4"\n#EXT-X-DISCONTINUITY');
    expect(header.indexOf("init-ad.mp4")).toBeLessThan(header.indexOf("#EXT-X-DISCONTINUITY"));
    const fromHeader = releaseHeldAds(header, 2)!.text;
    expect(fromHeader).not.toContain("init-ad.mp4");
    expect(fromHeader).toContain("init-live.mp4");
  });

  test("EXT-X-DISCONTINUITY-SEQUENCE grows by the DISCONTINUITY lines dropped; EXT-X-START goes", () => {
    const text = held().replace("#EXT-X-MEDIA-SEQUENCE:100", "#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-DISCONTINUITY-SEQUENCE:7\n#EXT-X-START:TIME-OFFSET=0.000");
    const release = releaseHeldAds(text, 2)!.text;
    expect(tag(release, "#EXT-X-DISCONTINUITY-SEQUENCE:")).toBe("9");
    expect(release).not.toContain("#EXT-X-START");
  });

  test("F-39: the live marker in and enough live segments after the block", () => {
    expect(liveMarkerOver(HELD, 4)).toBe(true);
    expect(liveMarkerOver(held({ live: 3 }), 4)).toBe(false);
    expect(liveMarkerOver(held({ live: 4 }), 4)).toBe(true);
    expect(liveMarkerOver(held({ live: 4, marker: false }), 4)).toBe(false);
  });
});

// Player across the polls of a break whose block is released
const MAIN = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/main.m3u8";
const FRONTPAGE = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-chunked.m3u8";
const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked",FRAME-RATE=60.000
${FRONTPAGE}
`;

// 8 live segments ending at live number `edge` (MEDIA-SEQUENCE = live number + `ahead`)
const live = (edge: number, ahead = 0) => {
  const first = edge - 7;
  const lines = ["#EXTM3U", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first + ahead}`, `#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`];
  for (let n = first; n <= edge; n++) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${at((n - 500) * 2)}`, "#EXTINF:2.000,live", `https://seg.example/live-${n}.ts`);
  return lines.join("\n");
};

const setup = (settings: Record<string, unknown> = {}, backup: () => string = () => live(510)) => {
  const states: boolean[] = [];
  const posted: string[] = [];
  const events: any[] = [];
  const player = new Player({
    logger: () => {},
    postMessage: (message: any) => {
      posted.push(message.type);
      if (message.type === "adState") states.push(message.blocking);
    },
    emit: (event: any) => events.push(event),
    request: ((url: string) => Promise.resolve(new Response(url === FRONTPAGE ? backup() : ""))) as any,
  } as any);
  player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, ...settings } as any);
  player.setChannel("channel");
  const stream = player.currentStream();
  stream.setStreamAccess(master, StreamType.FRONTPAGE);
  stream.createStreamAccess = (async () => stream.setStreamAccess(master, StreamType.FRONTPAGE)) as any;
  const types = () => events.map((event) => event.type);
  return { player, states, posted, events, types };
};

beforeEach(() => {
  spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("F-38, F-39: a break whose held block is released", () => {
  test("the page's playlist without the block from the poll with 2 live segments after it; the break ends there", async () => {
    const { player, states, events, types } = setup();
    await player.onFetch(live(499, -400), MAIN);
    await player.onFetch(held({ live: 0 }), MAIN);
    await player.onFetch(held({ live: 1 }), MAIN);
    expect(states).toEqual([true]);
    expect(types()).not.toContain("earlyRelease");
    const released = await player.onFetch(held({ live: 2 }), MAIN);
    expect(detectAds(released).adSegments).toEqual([]);
    expect(tag(released, "#EXT-X-MEDIA-SEQUENCE:")).toBe("105");
    expect(uris(released)).toEqual(["https://seg.example/live-500.ts", "https://seg.example/live-501.ts"]);
    expect(states).toEqual([true, false]);
    expect(events.filter((event) => event.type === "earlyRelease")).toEqual([{ type: "earlyRelease", count: 5, channel: "channel" }]);
    // the ad segments dropped are answered blank if the player asks for them
    expect(player.isBlankSegment("https://seg.example/ad-100.ts")).toBe(true);
    // the marker left the window, the block is still there: released again, no new event
    const again = await player.onFetch(held({ live: 3, marker: false }), MAIN);
    expect(uris(again)).toEqual(["https://seg.example/live-500.ts", "https://seg.example/live-501.ts", "https://seg.example/live-502.ts"]);
    expect(types().filter((type) => type === "earlyRelease")).toHaveLength(1);
    // Twitch drops the block: its playlist untouched
    const after = live(504, -395);
    expect(await player.onFetch(after, MAIN)).toBe(after);
    expect(states).toEqual([true, false]);
  });

  test("earlyAdRelease off: the block goes to the backups as before, the break ends when Twitch drops it", async () => {
    const { player, states, types } = setup({ earlyAdRelease: false, liveMarkerBreakEnd: false });
    await player.onFetch(live(499, -400), MAIN);
    const given = await player.onFetch(held({ live: 2 }), MAIN);
    expect(uris(given)).toEqual(uris(live(510)));
    expect(types()).not.toContain("earlyRelease");
    expect(states).toEqual([true]);
    await player.onFetch(live(504, -395), MAIN);
    expect(states).toEqual([true, false]);
  });

  test("liveMarkerBreakEnd off: released, the break's state kept until Twitch drops the block", async () => {
    const { player, states } = setup({ liveMarkerBreakEnd: false });
    await player.onFetch(live(499, -400), MAIN);
    await player.onFetch(held({ live: 0 }), MAIN);
    const released = await player.onFetch(held({ live: 2 }), MAIN);
    expect(detectAds(released).adSegments).toEqual([]);
    expect(states).toEqual([true]);
    await player.onFetch(live(504, -395), MAIN);
    expect(states).toEqual([true, false]);
  });

  test("F-39 with earlyAdRelease off: the break's state ends at 4 live segments after the block, its playlists still from the backups", async () => {
    const { player, states } = setup({ earlyAdRelease: false });
    await player.onFetch(live(499, -400), MAIN);
    await player.onFetch(held({ live: 3 }), MAIN);
    expect(states).toEqual([true]);
    const given = await player.onFetch(held({ live: 4 }), MAIN);
    expect(uris(given)).toEqual(uris(live(510)));
    expect(states).toEqual([true, false]);
  });

  test("a released break asks no reload at its end (reloadAfterAd on)", async () => {
    const { player, posted } = setup({ reloadAfterAd: true });
    await player.onFetch(live(499, -400), MAIN);
    await player.onFetch(held({ live: 0 }), MAIN);
    await player.onFetch(held({ live: 2 }), MAIN);
    await player.onFetch(live(504, -395), MAIN);
    expect(posted).not.toContain("reload");
  });

  test("a new stitched ad after the release is a new break", async () => {
    const { player, states, types } = setup();
    await player.onFetch(live(499, -400), MAIN);
    await player.onFetch(held({ live: 0 }), MAIN);
    await player.onFetch(held({ live: 2 }), MAIN);
    expect(states).toEqual([true, false]);
    // the next break, its ad segments at the end of the window, before Twitch dropped the old block
    const next = held({ seq: 110, ads: 3, live: 0, start: 40, marker: false });
    const given = await player.onFetch(next, MAIN);
    expect(uris(given)).toEqual(uris(live(510)));
    expect(states).toEqual([true, false, true]);
    // T-879: with a release of its own
    await player.onFetch(held({ seq: 110, ads: 3, live: 2, live0: 511, start: 40 }), MAIN);
    expect(states).toEqual([true, false, true, false]);
    expect(types().filter((type) => type === "earlyRelease")).toHaveLength(2);
  });

  // T-879: the archive's numbers (F-62) are kept through one break only
  test("a new stitched ad after the release: the archive is numbered after the player's last number again", async () => {
    const ARCHIVE = "https://archive.example/chunked/index-dvr.m3u8";
    const archive = ["#EXTM3U", "#EXT-X-TARGETDURATION:12", "#EXT-X-PLAYLIST-TYPE:EVENT", "#EXT-X-MEDIA-SEQUENCE:0", ...[0, 1, 2].flatMap((n) => ["#EXTINF:10.000,", `${n}.ts`])].join("\n");
    // every backup has ads: the archive serves both breaks
    const { player, events } = setup({}, () => held({ seq: 300, ads: 4, live: 0 }));
    const stream = player.currentStream();
    const request = (player as any).scope.request;
    (player as any).scope.request = (url: string) => (url === ARCHIVE ? Promise.resolve(new Response(archive)) : request(url));
    (stream as any).archive = { pick: () => ({ url: ARCHIVE, quality: "1080p60" }) };
    const numbered = async (page: string) => numbers(await player.onFetch(page, MAIN));
    const last = (map: Map<string, number>) => Math.max(...map.values());

    const before = await numbered(live(499, -400));
    const first = await numbered(held({ live: 0 }));
    expect([...first]).toEqual([["https://archive.example/chunked/1.ts", last(before) + 1], ["https://archive.example/chunked/2.ts", last(before) + 2]]);
    const released = await numbered(held({ seq: 100, live: 6 }));
    const second = await numbered(held({ seq: 111, ads: 3, live: 0, start: 40, marker: false }));
    expect([...second]).toEqual([["https://archive.example/chunked/1.ts", last(released) + 1], ["https://archive.example/chunked/2.ts", last(released) + 2]]);
    expect(events.filter((event) => event.type === "archiveUsed")).toHaveLength(2);
  });

  test("a backup whose own stitched ads are over is used without its held block", async () => {
    const backup = held({ seq: 300, ads: 4, live: 3, live0: 520 });
    const { player, events, types } = setup({}, () => backup);
    await player.onFetch(live(519, -400), MAIN);
    // the page's playlist in its ad, the marker not in yet
    const given = await player.onFetch(held({ seq: 120, ads: 6, live: 0, live0: 520, marker: false }), MAIN);
    expect(detectAds(given).adSegments).toEqual([]);
    expect(uris(given)).toEqual(["https://seg.example/live-520.ts", "https://seg.example/live-521.ts", "https://seg.example/live-522.ts"]);
    expect(types()).toContain("backupUsed");
    expect(events.filter((event) => event.type === "backupReleased")).toEqual([{ type: "backupReleased", playerType: StreamType.FRONTPAGE, count: 4, channel: "channel" }]);
  });
});
