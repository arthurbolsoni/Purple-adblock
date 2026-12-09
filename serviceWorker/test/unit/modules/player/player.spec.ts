import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { ANDROID_BACKUP_TYPES, ANONYMOUS_AUTOPLAY, BACKUP_FETCH_TIMEOUT_MS, DEFAULT_BACKUP_PLAYER_TYPES, HOME_BACKUP_TYPES, Player } from "../../../../src/modules/player/player";
import { tokenParams } from "../../../../src/modules/stream/backup-type";
import { Stream } from "../../../../src/modules/stream/stream";
import { StreamType } from "../../../../src/modules/stream/interface/stream.enum";
import { fixture } from "../../../harness/fixtures";

const LIVE = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:00:00.000Z
#EXTINF:2.000,live
https://seg.example/live-100.ts
#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:00:02.000Z
#EXTINF:2.000,live
https://seg.example/live-101.ts
`;

const ADS = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:00:00.000Z
#EXTINF:2.000,Amazon|AD-1
https://seg.example/ad-100.ts
#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:00:02.000Z
#EXTINF:2.000,Amazon|AD-1
https://seg.example/ad-101.ts
`;

// Legacy variant host: the 2.6.7 regex only reads URLs starting with `https://video` (see T-104).
const master = (prefix: string) => `#EXTM3U
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60 (source)",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked",FRAME-RATE=60.000
https://video-weaver.example.hls.ttvnw.net/v1/playlist/${prefix}-chunked.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p60",NAME="720p60",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p60",FRAME-RATE=60.000
https://video-weaver.example.hls.ttvnw.net/v1/playlist/${prefix}-720p60.m3u8
`;

const makeContext = (responses: Record<string, string> = {}) => {
  const posted: any[] = [];
  const requests: string[] = [];
  return {
    posted,
    requests,
    logger: () => {},
    postMessage: (message: any) => posted.push(message),
    request: async (url: any) => {
      requests.push(url);
      return new Response(responses[url] ?? "");
    },
  };
};

beforeEach(() => {
  spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe("Player.setChannel", () => {
  test("creates a stream for a new channel and reuses it when the channel comes back", () => {
    const player = new Player(makeContext());

    player.setChannel("first");
    const first = player.currentStream();
    expect(first).toBeInstanceOf(Stream);
    expect(first.channelName).toBe("first");

    player.setChannel("second");
    expect(player.actualChannel).toBe("second");
    expect(player.streamList.map((s) => s.channelName)).toEqual(["first", "second"]);

    player.setChannel("first");
    expect(player.currentStream()).toBe(first);
    expect(player.streamList).toHaveLength(2);
  });

  test("currentStream accepts another channel name", () => {
    const player = new Player(makeContext());
    player.setChannel("first");
    player.setChannel("second");
    expect(player.currentStream("first").channelName).toBe("first");
    expect(player.currentStream("missing")).toBeUndefined();
  });
});

describe("Player.isWhitelist", () => {
  test("false without settings", () => {
    const player = new Player(makeContext());
    player.setChannel("channel");
    expect(player.isWhitelist()).toBe(false);
  });

  test("true only for a channel in setting.whitelist", () => {
    const player = new Player(makeContext());
    player.setSettings({ whitelist: ["channel"], toggleProxy: false, proxyUrl: "" });

    player.setChannel("channel");
    expect(player.isWhitelist()).toBe(true);

    player.setChannel("other");
    expect(player.isWhitelist()).toBe(false);
  });
});

// T-201: a playlist has ads when the detector finds ad segments (SSAI); markers over live segments are MARKED_LIVE
describe("Player.hasAds", () => {
  test.each([
    ["media-ssai-midroll.m3u8", true],
    ["media-ssai-preroll.m3u8", true],
    ["media-midroll-numeric.m3u8", true],
    ["media-preroll-ft.m3u8", true],
    ["media-marked-live.m3u8", false],
    ["backup-announced-break.m3u8", false],
    ["media-false-positive.m3u8", false],
    ["media-live-ts.m3u8", false],
  ])("%s -> %p", (name, expected) => {
    expect(new Player(makeContext()).hasAds(fixture(`m3u8/${name}`))).toBe(expected);
  });

  test.each([
    [ADS, true],
    [LIVE, false],
    ["", false],
  ])("inline playlist %# -> %p", (text, expected) => {
    expect(new Player(makeContext()).hasAds(text)).toBe(expected);
  });
});

describe("Player.isAds", () => {
  test("without allowChange it reports ads and keeps playingAds", () => {
    const context = makeContext();
    const player = new Player(context);
    expect(player.isAds(ADS)).toBe(true);
    expect(player.playingAds).toBe(false);
    expect(context.posted).toEqual([]);
  });

  test("with allowChange, a change pauses and plays the player", async () => {
    jest.useFakeTimers();
    const context = makeContext();
    const player = new Player(context);

    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", pausePlayDelayMs: 1500, pausePlayOnBreaks: true });
    expect(player.isAds(ADS, true)).toBe(true);
    expect(player.playingAds).toBe(true);
    expect(context.posted).toEqual([{ type: "pause" }]);

    jest.advanceTimersByTime(1500);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(context.posted).toEqual([{ type: "pause" }, { type: "play" }, { type: "play" }]);

    // same state again: no new messages
    player.isAds(ADS, true);
    expect(context.posted).toHaveLength(3);
  });

  // T-604 (F-18): the wait between pause and play
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const withDelay = (pausePlayDelayMs?: any) => {
    const context = makeContext();
    const player = new Player(context);
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", ...(pausePlayDelayMs === undefined ? {} : { pausePlayDelayMs }) });
    return { context, player };
  };

  test.each([[500, 500], [1500, 1500]])("pausePlayDelayMs %p: play after %p ms", async (value, wait) => {
    jest.useFakeTimers();
    const { context, player } = withDelay(value);
    player.pauseAndPlay();
    jest.advanceTimersByTime(wait - 1);
    await settle();
    expect(context.posted).toEqual([{ type: "pause" }]);
    jest.advanceTimersByTime(1);
    await settle();
    expect(context.posted).toEqual([{ type: "pause" }, { type: "play" }, { type: "play" }]);
  });

  // T-604: the default is 0 since soak d (docs/findings/2026-10-08-pause-length.md)
  test.each([[0], [undefined], [-1], ["fast"]])("pausePlayDelayMs %p: pause and both play in the same turn", (value) => {
    const { context, player } = withDelay(value);
    player.pauseAndPlay();
    expect(context.posted).toEqual([{ type: "pause" }, { type: "play" }, { type: "play" }]);
  });

  // T-601 (F-15)
  test("with reloadAfterAd, the end of a break posts reload instead of pause/play", async () => {
    jest.useFakeTimers();
    const context = makeContext();
    const events: any[] = [];
    const player = new Player({ ...context, emit: (event: any) => events.push(event) });
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", reloadAfterAd: true, pausePlayOnBreaks: true });

    player.isAds(ADS, true);
    jest.advanceTimersByTime(1500);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    player.isAds(LIVE, true);

    expect(context.posted).toEqual([{ type: "pause" }, { type: "play" }, { type: "play" }, { type: "reload" }]);
    expect(events).toContainEqual({ type: "reloadRequested", channel: "" });
    expect(player.playingAds).toBe(false);
  });

  test("without reloadAfterAd, the end of a break pauses and plays as before", async () => {
    jest.useFakeTimers();
    const context = makeContext();
    const player = new Player(context);
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", pausePlayOnBreaks: true });
    player.isAds(ADS, true);
    player.isAds(LIVE, true);
    expect(context.posted.filter((m) => m.type === "pause")).toEqual([{ type: "pause" }, { type: "pause" }]);
    expect(context.posted).not.toContainEqual({ type: "reload" });
  });

  test("a reload the page could not do falls back to pause/play", async () => {
    jest.useFakeTimers();
    const context = makeContext();
    const events: any[] = [];
    const player = new Player({ ...context, emit: (event: any) => events.push(event) });

    player.onReloadResult(true);
    expect(context.posted).toEqual([]);

    player.onReloadResult(false);
    expect(context.posted).toEqual([{ type: "pause" }, { type: "play" }, { type: "play" }]);
    expect(events).toEqual([
      { type: "playerReloaded", ok: true, channel: "" },
      { type: "playerReloaded", ok: false, channel: "" },
    ]);
  });
});

describe("Player.onFetch", () => {
  test("a whitelisted channel gets the playlist unchanged and no request is made", async () => {
    const context = makeContext();
    const player = new Player(context);
    player.setSettings({ whitelist: ["channel"], toggleProxy: false, proxyUrl: "" });
    player.setChannel("channel");

    expect(await player.onFetch(ADS)).toBe(ADS);
    expect(context.requests).toEqual([]);
  });

  // T-101: the player often does not start on regenerated playlists (docs/findings/2026-10-07-backups-and-rewritten-playlists.md)
  test("without ads the playlist comes back unchanged", async () => {
    const player = new Player(makeContext());
    player.setChannel("channel");

    expect(await player.onFetch(LIVE)).toBe(LIVE);
    expect(player.freeStream).toBe(false);
  });

  test("with ads and backups that have ads too, the playlist comes back unchanged", async () => {
    jest.useFakeTimers();
    const frontpageUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-chunked.m3u8";
    const pictureUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/picture-chunked.m3u8";
    const player = new Player(makeContext({ [frontpageUrl]: ADS, [pictureUrl]: ADS }));
    player.setChannel("channel");
    const stream = player.currentStream();
    stream.setStreamAccess(master("frontpage"), StreamType.FRONTPAGE);
    stream.setStreamAccess(master("picture"), StreamType.PICTURE);
    stream.createStreamAccess = async () => {};

    expect(await player.onFetch(ADS)).toBe(ADS);
  });

  test("with ads, a clean frontpage backup is returned as is", async () => {
    jest.useFakeTimers();
    const frontpageUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-chunked.m3u8";
    const context = makeContext({ [frontpageUrl]: LIVE });
    const player = new Player(context);
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE, StreamType.PICTURE], lowQualityFallback: false, androidBackups: false });
    player.setChannel("channel");
    player.currentStream().setStreamAccess(master("frontpage"), StreamType.FRONTPAGE);

    expect(await player.onFetch(ADS)).toBe(LIVE);
    expect(context.requests).toEqual([frontpageUrl]);
  });

  test("the backup URL follows the selected quality", async () => {
    jest.useFakeTimers();
    const url720 = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-720p60.m3u8";
    const context = makeContext({ [url720]: LIVE });
    const player = new Player(context);
    player.quality = "720p60";
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE, StreamType.PICTURE], lowQualityFallback: false, androidBackups: false });
    player.setChannel("channel");
    player.currentStream().setStreamAccess(master("frontpage"), StreamType.FRONTPAGE);

    expect(await player.onFetch(ADS)).toBe(LIVE);
    expect(context.requests).toEqual([url720]);
  });

  // F-40 off: the type with ads loses its master; on (default): its first master stays; a new token either way
  test.each([
    [false, 0, [StreamType.FRONTPAGE]],
    [true, 1, [StreamType.FRONTPAGE]],
  ])("a backup with ads: the next type is tried; holdBackupTokens %p keeps %p master of it", async (hold, kept, tokens) => {
    jest.useFakeTimers();
    const frontpageUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-chunked.m3u8";
    const pictureUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/picture-chunked.m3u8";
    const context = makeContext({ [frontpageUrl]: ADS, [pictureUrl]: LIVE });
    const player = new Player(context);
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", holdBackupTokens: hold });
    player.setChannel("channel");
    const stream = player.currentStream();
    stream.setStreamAccess(master("frontpage"), StreamType.FRONTPAGE);
    stream.setStreamAccess(master("picture"), StreamType.PICTURE);
    const asked: string[] = [];
    stream.createStreamAccess = async (type: string) => void asked.push(type);

    expect(await player.onFetch(ADS)).toBe(LIVE);
    expect(context.requests).toEqual([frontpageUrl, pictureUrl]);
    expect(stream.getStreamByStreamType(StreamType.FRONTPAGE)).toHaveLength(kept);
    expect(stream.getStreamByStreamType(StreamType.PICTURE)).toHaveLength(1);
    expect(asked.filter((type) => type === StreamType.FRONTPAGE)).toEqual(tokens);
  });

  // T-103: the page requested usher v2, which 2.6.7 does not route, so no stream was stored
  test.each([["live", LIVE], ["ads", ADS]])("before the usher (no stream stored), a %s playlist comes back unchanged", async (_, text) => {
    jest.useFakeTimers();
    const context = makeContext();
    const player = new Player(context);

    expect(await player.onFetch(text)).toBe(text);
    expect(context.requests).toEqual([]);
    expect(context.posted).toEqual([]);
  });

  // T-104: one failing backup is dropped, the next one is tried
  test.each([
    ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["an error status", () => Promise.resolve(new Response("forbidden", { status: 403 }))],
  ])("a backup that fails with %s is dropped and the next type is tried", async (_, fail) => {
    jest.useFakeTimers();
    const frontpageUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-chunked.m3u8";
    const pictureUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/picture-chunked.m3u8";
    const requests: string[] = [];
    const context = {
      ...makeContext(),
      request: async (url: any) => {
        requests.push(url);
        return url === frontpageUrl ? fail() : new Response(LIVE);
      },
    };
    const player = new Player(context);
    player.setChannel("channel");
    const stream = player.currentStream();
    stream.setStreamAccess(master("frontpage"), StreamType.FRONTPAGE);
    stream.setStreamAccess(master("picture"), StreamType.PICTURE);
    stream.createStreamAccess = async () => {};

    expect(await player.onFetch(ADS)).toBe(LIVE);
    expect(requests).toEqual([frontpageUrl, pictureUrl]);
    expect(stream.getStreamByStreamType(StreamType.FRONTPAGE)).toEqual([]);
    expect(stream.getStreamByStreamType(StreamType.PICTURE)).toHaveLength(1);
  });

  // F-52 (T-853): a backup's playlist request that does not answer is aborted after 8 s and counts as failed
  test.each([
    [true, true],
    [false, false],
  ])("backupFetchTimeout %p: a backup that does not answer is aborted after 8 s, the next type tried: %p", async (on, tried) => {
    jest.useFakeTimers();
    const frontpageUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-chunked.m3u8";
    const pictureUrl = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/picture-chunked.m3u8";
    const requests: string[] = [];
    const context = {
      ...makeContext(),
      request: (url: any, init?: RequestInit) => {
        requests.push(url);
        if (url !== frontpageUrl) return Promise.resolve(new Response(LIVE));
        // never answers; rejects as fetch does when its signal aborts
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      },
    };
    const player = new Player(context);
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE, StreamType.PICTURE], parallelBackupFetch: false, backupFetchTimeout: on });
    player.setChannel("channel");
    const stream = player.currentStream();
    stream.setStreamAccess(master("frontpage"), StreamType.FRONTPAGE);
    stream.setStreamAccess(master("picture"), StreamType.PICTURE);
    stream.createStreamAccess = async () => {};

    let out: string | null = null;
    player.onFetch(ADS).then((text) => (out = text));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    jest.advanceTimersByTime(BACKUP_FETCH_TIMEOUT_MS - 1);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(requests).toEqual([frontpageUrl]);
    jest.advanceTimersByTime(1);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(requests).toEqual(tried ? [frontpageUrl, pictureUrl] : [frontpageUrl]);
    if (tried) {
      for (let i = 0; i < 20 && out == null; i++) await Promise.resolve();
      expect(out).toBe(LIVE);
      expect(stream.getStreamByStreamType(StreamType.FRONTPAGE)).toEqual([]);
    }
  });

  test("with ads and no backup yet, it requests backup tokens and keeps the ad playlist", async () => {
    jest.useFakeTimers();
    const player = new Player(makeContext());
    player.setChannel("channel");
    const requested: string[] = [];
    player.currentStream().createStreamAccess = async (type: StreamType) => {
      requested.push(type);
    };

    const out = await player.onFetch(ADS);
    // T-405: F-09 order, autoplay last (lowQualityFallback is on by default); F-35 (T-846): site@android before
    // picture-by-picture, picture-by-picture@android after it; F-43: channel_home_live and dashboard after site; no
    // site@ps4 (T-862)
    expect(requested).toEqual([StreamType.SITE, "channel_home_live", "dashboard", StreamType.POPOUT, StreamType.FRONTPAGE, StreamType.MOBILE_WEB, StreamType.EMBED, "site@android", StreamType.PICTURE, "picture-by-picture@android", StreamType.AUTOPLAY]);
    expect(out).toContain("https://seg.example/ad-100.ts");
    expect(player.freeStream).toBe(false);
  });
});

describe("Player messages to the page", () => {
  test("getQuality, getSettings, pause and play post their type", () => {
    const context = makeContext();
    const player = new Player(context);
    player.getQuality();
    player.getSettings();
    player.pause();
    player.play();
    expect(context.posted).toEqual([{ type: "getQuality" }, { type: "getSettings" }, { type: "pause" }, { type: "play" }]);
  });

  test("setIntegrityToken stores the token", () => {
    const player = new Player(makeContext());
    player.setIntegrityToken("INTEGRITY");
    expect(player.integrityToken).toBe("INTEGRITY");
  });
});

// T-406 (F-10): a type is skipped only when none of its servers gave a clean backup
describe("contaminated backup types", () => {
  test("a type whose backup was clean is tried again on the next poll, even if another of its servers had ads", async () => {
    jest.useFakeTimers();
    const player = new Player(makeContext());
    player.setChannel("channel");
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.POPOUT], lowQualityFallback: false, androidBackups: false });
    player.currentStream().createStreamAccess = async () => {};
    const tried: string[] = [];
    player.fetchm3u8ByStreamType = async (type) => {
      tried.push(type);
      return { data: LIVE, dump: [ADS, LIVE], contaminated: true };
    };

    expect(await player.onFetch(ADS)).toBe(LIVE);
    expect(await player.onFetch(ADS)).toBe(LIVE);
    expect(tried).toEqual([StreamType.POPOUT, StreamType.POPOUT]);
  });
});

// T-819: picture-by-picture masters have 360p only; a break that went to it from a 720p backup dropped the picture to
// 360p for a few seconds (25 times in soaks h to l) and once stood the video still 6 s at the way back to 720p
describe("default backup order", () => {
  test("the types that give 720p come first, then picture-by-picture (360p), autoplay last", () => {
    expect(DEFAULT_BACKUP_PLAYER_TYPES).toEqual([StreamType.SITE, StreamType.POPOUT, StreamType.FRONTPAGE, StreamType.MOBILE_WEB, StreamType.EMBED, StreamType.PICTURE]);
    expect(new Player(makeContext()).backupPlayerTypes().slice(-3)).toEqual([StreamType.PICTURE, "picture-by-picture@android", StreamType.AUTOPLAY]);
    const web = new Player(makeContext());
    web.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", androidBackups: false });
    expect(web.backupPlayerTypes().slice(-2)).toEqual([StreamType.PICTURE, StreamType.AUTOPLAY]);
  });

  // F-35 (T-838): logged in, at page prerolls, every type asked with platform android had no ads while every web type
  // but picture-by-picture had; logged out picture-by-picture@android had none (2026-11-27)
  // T-846: on 2026-12-06 site@android had ads at every logged-in break measured (16) and picture-by-picture with any
  // platform at none (B-064). site@android lists the source quality: after the types that give 720p, before
  // picture-by-picture (360p, T-819). picture-by-picture@android after the list
  test("androidBackups (default on): site@android before picture-by-picture, picture-by-picture@android after the list, autoplay last; off: none", () => {
    expect(ANDROID_BACKUP_TYPES).toEqual(["site@android", "picture-by-picture@android"]);
    expect(new Player(makeContext()).backupPlayerTypes()).toEqual([
      StreamType.SITE,
      "channel_home_live",
      "dashboard",
      StreamType.POPOUT,
      StreamType.FRONTPAGE,
      StreamType.MOBILE_WEB,
      StreamType.EMBED,
      "site@android",
      StreamType.PICTURE,
      "picture-by-picture@android",
      StreamType.AUTOPLAY,
    ]);
    const off = new Player(makeContext());
    off.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", androidBackups: false, homeBackups: false });
    expect(off.backupPlayerTypes()).toEqual([...DEFAULT_BACKUP_PLAYER_TYPES, StreamType.AUTOPLAY]);
  });

  // F-43 (T-850): channel_home_live and dashboard after site
  test("homeBackups (default on): channel_home_live and dashboard after site in the default list; a list of the setting as it is", () => {
    expect(HOME_BACKUP_TYPES).toEqual(["channel_home_live", "dashboard"]);
    expect(new Player(makeContext()).backupPlayerTypes().slice(0, 4)).toEqual([StreamType.SITE, "channel_home_live", "dashboard", StreamType.POPOUT]);
    const custom = new Player(makeContext());
    custom.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.SITE, StreamType.POPOUT], androidBackups: false, lowQualityFallback: false });
    expect(custom.backupPlayerTypes()).toEqual([StreamType.SITE, StreamType.POPOUT]);
    const off = new Player(makeContext());
    off.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", homeBackups: false });
    expect(off.backupPlayerTypes()).not.toContain("dashboard");
  });

  // T-862: F-42's site@ps4 is gone (the reference script removed site-PS4; it listed ad segments at every
  // preroll Purple measured, logged in and out)
  test("site@ps4 is not a backup type: no token asked for it at a preroll, at the load or at a midroll", async () => {
    const player = new Player(makeContext());
    player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", ps4PrerollBackup: true } as any);
    expect(player.backupPlayerTypes()).not.toContain("site@ps4");
    player.setChannel("channel");
    const requested: string[] = [];
    player.currentStream().createStreamAccess = async (type: string) => void requested.push(type);
    player.prewarmAtLoad();
    const preroll = ADS.replace("#EXT-X-MEDIA-SEQUENCE", '#EXT-X-DATERANGE:ID="stitched-ad-9",CLASS="twitch-stitched-ad",START-DATE="2026-10-03T12:00:00.000Z",DURATION=2.000,X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"\n#EXT-X-MEDIA-SEQUENCE');
    await player.onFetch(preroll);
    expect(requested.length).toBeGreaterThan(0);
    expect(requested).not.toContain("site@ps4");
  });

  // F-41 (T-848): logged in, autoplay asked without Authorization gave live segments at 8 of 11 breaks (B-065)
  test("anonymousAutoplay (default on): autoplay~anon before autoplay when the page's GQL requests carry Authorization", () => {
    expect(ANONYMOUS_AUTOPLAY).toBe("autoplay~anon");
    const loggedOut = new Player(makeContext());
    expect(loggedOut.backupPlayerTypes()).not.toContain("autoplay~anon");
    const loggedIn = new Player({ ...makeContext(), gqlHeaders: { Authorization: "OAuth OAUTH" } } as any);
    expect(loggedIn.backupPlayerTypes().slice(-2)).toEqual(["autoplay~anon", StreamType.AUTOPLAY]);
    const off = new Player({ ...makeContext(), gqlHeaders: { Authorization: "OAuth OAUTH" } } as any);
    off.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", anonymousAutoplay: false });
    expect(off.backupPlayerTypes()).not.toContain("autoplay~anon");
    const noFallback = new Player({ ...makeContext(), gqlHeaders: { Authorization: "OAuth OAUTH" } } as any);
    noFallback.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", lowQualityFallback: false });
    expect(noFallback.backupPlayerTypes()).not.toContain("autoplay~anon");
  });

  // T-859: logged out, twitch.tv's PlaybackAccessToken request carries `Authorization: undefined` (1 of 30 GQL requests
  // of a page load, 2026-12-07); the rest carry none
  test("a page that is not logged in: an Authorization without an OAuth token (undefined, null, empty) is not a login", () => {
    for (const value of ["undefined", "null", "", " ", "OAuth", "OAuth ", "OAuth undefined", "OAuth null", "Bearer undefined"]) {
      const player = new Player({ ...makeContext(), gqlHeaders: { Authorization: value } } as any);
      expect([value, player.backupPlayerTypes().includes("autoplay~anon")]).toEqual([value, false]);
    }
    const lower = new Player({ ...makeContext(), gqlHeaders: { authorization: "OAuth OAUTH" } } as any);
    expect(lower.backupPlayerTypes()).toContain("autoplay~anon");
  });

  test("a list of the setting: site@android before its picture-by-picture, else after it, picture-by-picture@android after it; a list that names one of them keeps its place, once", () => {
    const short = new Player(makeContext());
    short.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.SITE, StreamType.FRONTPAGE], lowQualityFallback: false });
    expect(short.backupPlayerTypes()).toEqual([StreamType.SITE, StreamType.FRONTPAGE, "site@android", "picture-by-picture@android"]);
    const picture = new Player(makeContext());
    picture.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.PICTURE, StreamType.SITE], lowQualityFallback: false });
    expect(picture.backupPlayerTypes()).toEqual(["site@android", StreamType.PICTURE, StreamType.SITE, "picture-by-picture@android"]);
    const named = new Player(makeContext());
    named.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: ["site@android", StreamType.SITE, "picture-by-picture@android", StreamType.PICTURE], lowQualityFallback: false });
    expect(named.backupPlayerTypes()).toEqual(["site@android", StreamType.SITE, "picture-by-picture@android", StreamType.PICTURE]);
  });

  // F-10: the type of the last clean backup given goes first, an android one too
  test("a pinned android type goes first", async () => {
    jest.useFakeTimers();
    const player = new Player(makeContext());
    player.setChannel("channel");
    player.currentStream().createStreamAccess = async () => {};
    player.fetchm3u8ByStreamType = async (type) => (type === "site@android" ? { data: LIVE, dump: [LIVE], contaminated: false } : { data: null, dump: [ADS], contaminated: true });
    expect(await player.onFetch(ADS)).toBe(LIVE);
    expect(player.backupPlayerTypes()[0]).toBe("site@android");
  });

  test("tokenParams: the playerType and platform of a backup type; F-41: ~anon asks without Authorization", () => {
    expect(tokenParams("site@android")).toEqual({ playerType: "site", platform: "android", anonymous: false });
    expect(tokenParams(StreamType.AUTOPLAY)).toEqual({ playerType: "autoplay", platform: "android", anonymous: false });
    expect(tokenParams(StreamType.POPOUT)).toEqual({ playerType: "popout", platform: "web", anonymous: false });
    expect(tokenParams("autoplay~anon")).toEqual({ playerType: "autoplay", platform: "android", anonymous: true });
    expect(tokenParams("site@ps4~anon")).toEqual({ playerType: "site", platform: "ps4", anonymous: true });
  });
});
