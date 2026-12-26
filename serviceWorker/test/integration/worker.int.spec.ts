// Worker pipeline as it runs inside the Twitch player worker (bootstrapWorker on a fake scope), against FakeTwitch.
// Characterizes Purple 2.6.7: usher -> channel, media playlist -> ad check -> backup by playerType (E3, E4),
// merge by PROGRAM-DATE-TIME (E5), picture-by-picture capture (E10), pause/play on ad state changes (E6).
import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { Parser } from "m3u8-parser";
import { silenceConsole } from "../harness/console";
import { fixture } from "../harness/fixtures";
import { createWorkerScope, type WorkerHarness } from "../harness/worker-scope";
import { FakeTwitch, sigFor, tokenFor } from "../harness/fake-twitch";
import { StreamType } from "../../src/modules/stream/interface/stream.enum";
import { stripAdDateranges } from "../../src/modules/player/m3u8";
import { StitchMarks } from "../../src/modules/player/stitch-marks";
import { HELD_RECHECK_MAX, PENDING_TOKENS_MS, STITCH_AGAIN_MAX } from "../../src/modules/player/player";
import { scrubAdMarkup } from "../../src/modules/player/ad-markup";

silenceConsole();

const HOST = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/";
const USHER = "https://usher.ttvnw.net/api/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG";
const MAIN = `${HOST}chunked.m3u8`;
const FRONTPAGE = `${HOST}frontpage-chunked.m3u8`;
const PICTURE = `${HOST}picture-chunked.m3u8`;

// master-video-weaver.m3u8 with the variant URLs of one playerType
const masterFor = (prefix: string) => fixture("m3u8/master-video-weaver.m3u8").replaceAll(HOST, HOST + prefix);

const uris = (text: string) => {
  const parser = new Parser();
  parser.push(text);
  parser.end();
  return parser.manifest.segments.map((s: any) => s.uri.split("/").pop());
};

// Backup token requests run without being awaited by the poll; wait until they settle.
const settle = async (until: () => boolean) => {
  for (let i = 0; i < 50 && !until(); i++) await Bun.sleep(1);
};

const setup = () => {
  const worker = createWorkerScope();
  worker.twitch.master("channel", masterFor(""));
  return worker;
};

// The 2.6.7 chain (frontpage, then picture-by-picture), for tests about the mechanics rather than the type list (T-405)
// F-49, F-50 (T-853): the playlist as the player gets it with both settings on (default)
const scrubbed = (text: string) => scrubAdMarkup(text, { slots: true, urls: true });

const twoTypes = (worker: ReturnType<typeof createWorkerScope>) =>
  worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE, StreamType.PICTURE], lowQualityFallback: false });

describe("worker pipeline", () => {
  test("bootstrapping registers the routes and asks the page for settings", () => {
    const worker = setup();
    expect(worker.router.routes.map((r) => (typeof r.match === "string" ? r.match : r.propertyKey === "onBlankSegment" ? "ad URI answered blank" : "variant of the player's master"))).toEqual([
      "ad URI answered blank",
      "usher.ttvnw.net/api/v2/channel/hls/",
      "usher.ttvnw.net/api/channel/hls/",
      "variant of the player's master",
      "ttvnw.net/v1/playlist/",
      "picture-by-picture",
    ]);
    expect(worker.posted).toEqual([{ type: "getSettings" }]);
  });

  test("usher: the master passes through and the channel is stored", async () => {
    const worker = setup();
    expect(await worker.text(USHER)).toBe(masterFor(""));
    expect(worker.player.actualChannel).toBe("channel");
    expect(worker.player.currentStream().channelName).toBe("channel");
    expect(worker.twitch.callsOf("usher")).toHaveLength(1);
  });

  test("segments and other requests are not routed", async () => {
    const worker = setup();
    await worker.fetch("https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/live-1000.ts");
    expect(worker.twitch.calls.map((c) => c.kind)).toEqual(["unknown"]);
    expect(worker.player.actualChannel).toBe("");
  });

  test("a media playlist without ads keeps its segments and makes no token request", async () => {
    const worker = setup();
    const live = fixture("m3u8/media-live-ts.m3u8");
    worker.twitch.mediaPlaylist(MAIN, live);
    await worker.text(USHER);

    const out = await worker.text(MAIN);

    expect(uris(out)).toEqual(uris(live));
    expect(worker.twitch.callsOf("gql")).toEqual([]);
    // F-31: the only event is the usher's channelLoaded, for the diagnostic log
    expect(worker.posted.filter((m) => m.type !== "purpleEvent")).toEqual([{ type: "getSettings" }]);
    expect(worker.posted.filter((m) => m.type === "purpleEvent").map((m) => m.event.type)).toEqual(["channelLoaded"]);
  });

  // T-101
  test.each(["media-live-ts.m3u8", "media-live-fmp4.m3u8", "media-ll-hls.m3u8"])("%s without ads comes out byte-identical", async (name) => {
    const worker = setup();
    const live = fixture(`m3u8/${name}`);
    worker.twitch.mediaPlaylist(MAIN, live);
    await worker.text(USHER);

    expect(await worker.text(MAIN)).toBe(live);
  });

  test("ad break: backup tokens are requested, then the clean frontpage backup replaces the playlist", async () => {
    const worker = setup();
    twoTypes(worker);
    const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
    const clean = fixture("m3u8/backup-clean.m3u8");
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(MAIN, midroll);
    worker.twitch.mediaPlaylist(FRONTPAGE, clean);
    worker.send("setIntegrity", JSON.stringify({ token: "INTEGRITY" }));
    await worker.text(USHER);

    // first poll: no backup yet, the ad playlist goes out with its lines (without the ad's DATERANGE lines, F-20) and
    // the tokens are requested
    const first = await worker.text(MAIN);
    expect(first).toBe(stripAdDateranges(midroll));
    expect(worker.posted).toContainEqual({ type: "pause" });

    await settle(() => worker.player.currentStream().serverList.length === 2);
    const gql = worker.twitch.callsOf("gql");
    expect(gql.map((c) => c.playerType)).toEqual([StreamType.FRONTPAGE, StreamType.PICTURE]);
    expect(gql.every((c) => c.headers["client-integrity"] === "INTEGRITY")).toBe(true);
    expect(worker.twitch.callsOf("usher").map((c) => c.playerType)).toEqual(["site", StreamType.FRONTPAGE, StreamType.PICTURE]);

    // second poll: the frontpage backup has no ads and is returned as is
    expect(await worker.text(MAIN)).toBe(clean);
    expect(worker.twitch.callsOf("media").map((c) => c.url)).toEqual([MAIN, MAIN, FRONTPAGE]);
  });

  // F-34 (T-838, #113): at a preroll the first poll with ad segments came 0.76 s after the load, before the tokens F-22
  // asked at the load came back: every type had no master, and the page's playlist went out with its ad segments blank
  describe("tokens in flight at a poll with ads (awaitPendingTokens)", () => {
    // a FakeTwitch whose token answers wait until `release`
    const gated = () => {
      const twitch = new FakeTwitch();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const fetch = twitch.fetch;
      twitch.fetch = async (input: any, init?: any) => {
        if (String((input && input.url) || input).startsWith("https://gql.twitch.tv/gql")) await gate;
        return fetch(input, init);
      };
      return { twitch, release };
    };
    const boot = (settings: object) => {
      const { twitch, release } = gated();
      const worker = createWorkerScope(twitch);
      worker.twitch.master("channel", masterFor(""));
      worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
      worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-preroll.m3u8"));
      worker.twitch.mediaPlaylist(FRONTPAGE, fixture("m3u8/backup-clean.m3u8"));
      worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, prewarmAtLoad: true, ...settings });
      return { worker, release };
    };

    test("the poll waits for them and gives the clean backup", async () => {
      const { worker, release } = boot({});
      await worker.text(USHER);
      await settle(() => worker.twitch.callsOf("gql").length === 1);
      const poll = worker.text(MAIN);
      setTimeout(release, 20);
      expect(await poll).toBe(fixture("m3u8/backup-clean.m3u8"));
    });

    test(`it waits ${PENDING_TOKENS_MS} ms at most`, async () => {
      const { worker, release } = boot({});
      await worker.text(USHER);
      await settle(() => worker.twitch.callsOf("gql").length === 1);
      const started = Date.now();
      const out = await worker.text(MAIN);
      release();
      expect(Date.now() - started).toBeGreaterThanOrEqual(PENDING_TOKENS_MS - 20);
      expect(out).not.toBe(fixture("m3u8/backup-clean.m3u8"));
    }, PENDING_TOKENS_MS + 3000);

    test("awaitPendingTokens off: the poll does not wait", async () => {
      const { worker, release } = boot({ awaitPendingTokens: false });
      await worker.text(USHER);
      await settle(() => worker.twitch.callsOf("gql").length === 1);
      const started = Date.now();
      const out = await worker.text(MAIN);
      release();
      expect(Date.now() - started).toBeLessThan(200);
      expect(out).not.toBe(fixture("m3u8/backup-clean.m3u8"));
    });
  });

  // F-35 (T-838, #113): at a logged-in viewer's preroll every web type had ads and the types asked with platform
  // android had none
  test("androidBackups: the web types with ads, site@android clean: its playlist replaces the page's", async () => {
    const worker = setup();
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.SITE, StreamType.FRONTPAGE], lowQualityFallback: false, androidBackups: true });
    const ANDROID = `${HOST}android-chunked.m3u8`;
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("android-"), "site@android");
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-preroll.m3u8"));
    worker.twitch.mediaPlaylist(FRONTPAGE, fixture("m3u8/backup-ads.m3u8"));
    worker.twitch.mediaPlaylist(ANDROID, fixture("m3u8/backup-clean.m3u8"));
    await worker.text(USHER);
    await worker.text(MAIN);
    await settle(() => worker.player.currentStream().getStreamByStreamType("site@android").length === 1);
    expect(await worker.text(MAIN)).toBe(fixture("m3u8/backup-clean.m3u8"));
    const asked = worker.twitch.callsOf("gql").map((c) => { const v = JSON.parse(c.body!).variables; return `${v.playerType}/${v.platform}`; });
    expect(asked).toContain("site/android");
    expect(asked).toContain("picture-by-picture/android");
    expect(asked).toContain("site/web");
  });

  // F-40 (T-848): with holdBackupTokens (default on) the type keeps its master; off, it is dropped
  test.each([
    [true, 1],
    [false, 0],
  ])("ad break: a backup with ad segments is not used, its live segments replace the ads by PROGRAM-DATE-TIME; holdBackupTokens %p keeps %p master", async (hold, kept) => {
    const worker = setup();
    const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
    // an ad segment at 12:10:00, not where the main stream has its ads: the backup is SSAI and dropped
    const markedBackup = fixture("m3u8/backup-clean.m3u8").replace(
      "#EXTINF:2.000,live\nhttps://edge.j.cloudfront.hls.ttvnw.net/v1/segment/backup-3000.ts",
      "#EXTINF:2.000,Amazon|AD_ID\nhttps://edge.j.cloudfront.hls.ttvnw.net/v1/segment/backup-3000.ts",
    );
    const stream = () => worker.player.currentStream();
    worker.twitch.mediaPlaylist(MAIN, midroll);
    worker.twitch.mediaPlaylist(FRONTPAGE, markedBackup);
    await worker.text(USHER);
    stream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    stream().createStreamAccess = async () => {};
    worker.player.setSettings({ ...worker.player.setting!, holdBackupTokens: hold });

    const out = await worker.text(MAIN);

    expect(uris(out)).toEqual(["live-2000.ts", "live-2001.ts", "live-2002.ts", "backup-3003.ts", "backup-3004.ts", "backup-3005.ts", "live-2006.ts", "live-2007.ts"]);
    expect(stream().getStreamByStreamType(StreamType.FRONTPAGE)).toHaveLength(kept);
    expect(worker.player.freeStream).toBe(true);
  });

  test("picture-by-picture: the usher response is stored as a backup and the player gets an empty body", async () => {
    const worker = setup();
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    await worker.text(USHER);

    const response = await worker.fetch(
      `https://usher.ttvnw.net/api/channel/hls/channel.m3u8?token=TOKEN-picture-by-picture&player_type=picture-by-picture`,
    );

    expect(await response.text()).toBe("");
    const [server] = worker.player.currentStream().getStreamByStreamType(StreamType.PICTURE);
    expect(server.urlList[0].url).toBe(PICTURE);
    expect(worker.player.actualChannel).toBe("channel");
  });

  // F-19 (T-409): the page asks for a picture-by-picture master 3 to 11 s before each stitched midroll (B-044)
  describe("prewarmed backups", () => {
    const PBYP = "https://usher.ttvnw.net/api/channel/hls/channel.m3u8?token=TOKEN-picture-by-picture&player_type=picture-by-picture";
    // through the setSettings message, with debug on so the events are posted
    const prewarm = (worker: WorkerHarness, on?: boolean) =>
      worker.send("setSettings", {
        debug: true,
        whitelist: [],
        toggleProxy: false,
        proxyUrl: "",
        backupPlayerTypes: [StreamType.SITE, StreamType.FRONTPAGE],
        lowQualityFallback: false,
        ...(on === undefined ? {} : { prewarmBackups: on }),
      });

    afterEach(() => setSystemTime());

    test("with prewarmBackups, the page's picture-by-picture request brings a token for every backup type", async () => {
      const worker = setup();
      prewarm(worker, true);
      worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE).master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
      await worker.text(USHER);
      expect(await (await worker.fetch(PBYP)).text()).toBe("");
      await settle(() => worker.twitch.callsOf("gql").length === 2);
      expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual([StreamType.SITE, StreamType.FRONTPAGE]);
      await settle(() => worker.player.currentStream().getStreamByStreamType(StreamType.FRONTPAGE).length === 1);
      expect(worker.player.currentStream().getStreamByStreamType(StreamType.FRONTPAGE)[0].urlList[0].url).toBe(FRONTPAGE);
      const events = worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "backupsPrewarmed").map((m) => m.event);
      expect(events).toEqual([expect.objectContaining({ type: "backupsPrewarmed", count: 2 })]);
    });

    test("prewarmBackups false: no token request", async () => {
      const worker = setup();
      prewarm(worker, false);
      worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
      await worker.text(USHER);
      await worker.fetch(PBYP);
      await Bun.sleep(5);
      expect(worker.twitch.callsOf("gql")).toEqual([]);
    });

    // T-410: on by default since soak f (docs/findings/2026-10-08-prewarm-backups.md)
    test("without the setting, the tokens are asked (default on)", async () => {
      const worker = setup();
      prewarm(worker);
      worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
      await worker.text(USHER);
      await worker.fetch(PBYP);
      await settle(() => worker.twitch.callsOf("gql").length === 2);
      expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual([StreamType.SITE, StreamType.FRONTPAGE]);
    });

    // usher has no frontpage master here, so frontpage stays without one after each prewarm
    test("at most once a minute", async () => {
      const worker = setup();
      prewarm(worker, true);
      worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
      setSystemTime(new Date("2026-10-08T12:00:00Z"));
      await worker.text(USHER);
      await worker.fetch(PBYP);
      await worker.fetch(PBYP);
      await settle(() => worker.twitch.callsOf("gql").length === 2);
      await Bun.sleep(5);
      expect(worker.twitch.callsOf("gql")).toHaveLength(2);
      setSystemTime(new Date("2026-10-08T12:01:01Z"));
      await worker.fetch(PBYP);
      await settle(() => worker.twitch.callsOf("gql").length === 3);
      expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual([StreamType.SITE, StreamType.FRONTPAGE, StreamType.FRONTPAGE]);
    });

    // T-410: a type keeps its master until its backup fails or announces a break; only the others get a token
    test("only the backup types with no stored master get a token", async () => {
      const worker = setup();
      prewarm(worker, true);
      worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
      await worker.text(USHER);
      worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
      await worker.fetch(PBYP);
      await settle(() => worker.twitch.callsOf("gql").length === 1);
      await Bun.sleep(5);
      expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual([StreamType.SITE]);
      const events = worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "backupsPrewarmed").map((m) => m.event);
      expect(events).toEqual([expect.objectContaining({ type: "backupsPrewarmed", count: 1 })]);
    });

    // T-812 (F-22): midrolls announced in the first seconds of a load came before any backup token was asked
    test("prewarmAtLoad: the page's usher request brings tokens for the backup types", async () => {
      const worker = setup();
      worker.send("setSettings", { debug: true, whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.SITE, StreamType.FRONTPAGE], lowQualityFallback: false, prewarmAtLoad: true });
      await worker.text(USHER);
      await settle(() => worker.twitch.callsOf("gql").length === 2);
      expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual([StreamType.SITE, StreamType.FRONTPAGE]);
    });

    // on by default since T-812's scheduled joins (docs/findings/2026-10-09-prewarm-at-load.md)
    test("without the setting, the usher request brings the tokens (default on)", async () => {
      const worker = createWorkerScope(undefined, { productDefaults: true });
      worker.twitch.master("channel", masterFor(""));
      prewarm(worker, true);
      await worker.text(USHER);
      // F-35: with the defaults the two android types get their tokens too, site@android after the list's types that
      // give 720p (T-846)
      await settle(() => worker.twitch.callsOf("gql").length === 4);
      expect(worker.twitch.callsOf("gql").map((c) => `${c.playerType}/${JSON.parse(c.body!).variables.platform}`)).toEqual(["site/web", "frontpage/web", "site/android", "picture-by-picture/android"]);
    });

    test("prewarmAtLoad off: the usher request brings no token", async () => {
      const worker = setup();
      worker.send("setSettings", { debug: true, whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.SITE, StreamType.FRONTPAGE], lowQualityFallback: false, prewarmAtLoad: false });
      await worker.text(USHER);
      await Bun.sleep(5);
      expect(worker.twitch.callsOf("gql")).toEqual([]);
    });

    test("every backup type with a master: no token request and no event", async () => {
      const worker = setup();
      prewarm(worker, true);
      worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
      await worker.text(USHER);
      worker.player.currentStream().setStreamAccess(masterFor("site-"), StreamType.SITE);
      worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
      await worker.fetch(PBYP);
      await Bun.sleep(5);
      expect(worker.twitch.callsOf("gql")).toEqual([]);
      expect(worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "backupsPrewarmed")).toEqual([]);
    });
  });

  // T-103: the Twitch page requests usher v2 (docs/findings/2026-10-07-e2e-harness.md)
  test.each([
    ["v1", "https://usher.ttvnw.net/api/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG"],
    ["v2", "https://usher.ttvnw.net/api/v2/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG"],
  ])("usher %s: the master passes through and the channel is stored", async (_, usher) => {
    const worker = setup();
    expect(await worker.text(usher)).toBe(masterFor(""));
    expect(worker.player.actualChannel).toBe("channel");
    expect(worker.player.currentStream().channelName).toBe("channel");
  });

  test("the channel comes from the usher path, not from the query string", async () => {
    const worker = setup();
    worker.twitch.master("other_channel", masterFor(""));
    await worker.text("https://usher.ttvnw.net/api/v2/channel/hls/other_channel.m3u8?token=PAGE_TOKEN&note=hls/x.m3u8");
    expect(worker.player.actualChannel).toBe("other_channel");
  });

  test("an ad playlist before the usher comes back unchanged, with no token request", async () => {
    const worker = setup();
    const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
    worker.twitch.mediaPlaylist(MAIN, midroll);

    const response = await worker.fetch(MAIN);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(midroll);
    expect(worker.twitch.callsOf("gql")).toEqual([]);
  });

  // T-602: the worker keeps the value of setSettings (C-10): the setting's backup list and whitelist apply
  test("settings sent by the page apply: the backup list on this break, the whitelist from the next poll", async () => {
    const worker = setup();
    const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
    const clean = fixture("m3u8/backup-clean.m3u8");
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(MAIN, midroll);
    worker.twitch.mediaPlaylist(FRONTPAGE, clean);
    const settings = { whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE, StreamType.PICTURE], lowQualityFallback: false };
    worker.send("setSettings", settings);
    await worker.text(USHER);

    await worker.text(MAIN);
    await settle(() => worker.player.currentStream().serverList.length === 2);
    expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual([StreamType.FRONTPAGE, StreamType.PICTURE]);
    expect(await worker.text(MAIN)).toBe(clean);

    // the channel is added to the whitelist mid-session: the next poll gets Twitch's playlist, no backup is fetched
    worker.send("setSettings", { ...settings, whitelist: ["channel"] });
    expect(worker.player.isWhitelist()).toBe(true);
    const media = worker.twitch.callsOf("media").length;
    expect(await worker.text(MAIN)).toBe(midroll);
    expect(worker.twitch.callsOf("media").length).toBe(media + 1);
  });

  // CLAUDE.md rule 5: a failure in the blocking logic returns Twitch's original playlist
  test("a failure while handling a media playlist returns the original playlist", async () => {
    const worker = setup();
    const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
    worker.twitch.mediaPlaylist(MAIN, midroll);
    await worker.text(USHER);
    worker.player.onFetch = async () => {
      throw new TypeError("boom");
    };

    const response = await worker.fetch(MAIN);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(midroll);
  });

  // T-104: current masters list their variants on <edge>.playlist.ttvnw.net (Q-013)
  test("ad break with backup masters on *.playlist.ttvnw.net: the clean frontpage backup replaces the playlist", async () => {
    const EDGE = "https://edge.playlist.ttvnw.net/v1/playlist/";
    const avcFor = (prefix: string) => fixture("m3u8/master-avc.m3u8").replaceAll(EDGE, EDGE + prefix);
    const worker = createWorkerScope();
    const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
    const clean = fixture("m3u8/backup-clean.m3u8");
    worker.twitch.master("channel", avcFor(""));
    worker.twitch.master("channel", avcFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", avcFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(`${EDGE}chunked.m3u8`, midroll);
    worker.twitch.mediaPlaylist(`${EDGE}frontpage-chunked.m3u8`, clean);
    await worker.text("https://usher.ttvnw.net/api/v2/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG");

    await worker.text(`${EDGE}chunked.m3u8`);
    await settle(() => worker.player.currentStream().serverList.length === 2);

    expect(await worker.text(`${EDGE}chunked.m3u8`)).toBe(clean);
    expect(worker.twitch.calls.map((c) => c.url)).not.toContain("undefined");
  });

  test("a media playlist listed in the player's master is handled even without the v1/playlist path", async () => {
    const worker = createWorkerScope();
    twoTypes(worker);
    const variant = "https://edge.playlist.ttvnw.net/v2/hls/opaque-1.m3u8";
    worker.twitch.master("channel", `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,IVS-NAME="720p60"
${variant}
`);
    worker.twitch.mediaPlaylist(variant, fixture("m3u8/media-ssai-preroll.m3u8"));
    worker.twitch.mediaPlaylist("https://edge.playlist.ttvnw.net/v2/hls/other.m3u8", fixture("m3u8/media-ssai-preroll.m3u8"));
    await worker.text("https://usher.ttvnw.net/api/v2/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG");

    // a URL that is not in the master and does not match v1/playlist is not handled: no backup token request
    await worker.text("https://edge.playlist.ttvnw.net/v2/hls/other.m3u8");
    await Bun.sleep(5);
    expect(worker.twitch.callsOf("gql")).toEqual([]);

    // the variant of the player's master is handled: its ad playlist starts the backup token requests
    await worker.text(`${variant}?player_backend=mediaplayer`);
    await settle(() => worker.twitch.callsOf("gql").length === 2);
    expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual([StreamType.FRONTPAGE, StreamType.PICTURE]);
  });

  // T-105
  test("two concurrent ad polls make one token request per playerType and store one server each", async () => {
    const worker = setup();
    twoTypes(worker);
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-midroll.m3u8"));
    // F-34: the second poll waits for the tokens the first asked and reads the backups' playlists
    worker.twitch.mediaPlaylist(FRONTPAGE, fixture("m3u8/backup-clean.m3u8"));
    worker.twitch.mediaPlaylist(PICTURE, fixture("m3u8/backup-clean.m3u8"));
    await worker.text(USHER);

    await Promise.all([worker.text(MAIN), worker.text(MAIN)]);
    await settle(() => worker.player.currentStream().serverList.length === 2);
    await Bun.sleep(5);

    expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual([StreamType.FRONTPAGE, StreamType.PICTURE]);
    expect(worker.player.currentStream().serverList.map((s) => s.type)).toEqual([StreamType.FRONTPAGE, StreamType.PICTURE]);
  });

  // T-202: markers over live segments (the ad comes client-side): untouched, no backup lookup, no pause/play
  // F-49 (T-853): but its twitch-maf-ad DATERANGE, which the player shrinks the stream for
  test("a MARKED_LIVE playlist comes out identical but its twitch-maf-ad line, with no token request and no pause/play", async () => {
    const worker = setup();
    const marked = fixture("m3u8/media-marked-live.m3u8");
    worker.twitch.mediaPlaylist(MAIN, marked);
    await worker.text(USHER);
    const withoutSlot = marked.split("\n").filter((line) => !line.includes('CLASS="twitch-maf-ad"')).join("\n");
    expect(withoutSlot).not.toBe(marked);

    expect(await worker.text(MAIN)).toBe(withoutSlot);
    worker.player.setSettings({ ...worker.player.setting!, stripAdSlotMarkers: false });
    expect(await worker.text(MAIN)).toBe(marked);
    await Bun.sleep(5);

    expect(worker.twitch.callsOf("gql")).toEqual([]);
    expect(worker.posted.filter((m) => m.type === "pause" || m.type === "play")).toEqual([]);
  });

  // T-201, T-204: a backup with a twitch-maf-ad marker over live segments is usable (B-032)
  test("ad break: a MARKED_LIVE backup replaces the playlist", async () => {
    const worker = setup();
    const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
    const markedBackup = fixture("m3u8/media-marked-live.m3u8").replaceAll("/live-", "/backup-");
    worker.twitch.mediaPlaylist(MAIN, midroll);
    worker.twitch.mediaPlaylist(`${HOST}frontpage-chunked.m3u8`, markedBackup);
    await worker.text(USHER);
    worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.player.currentStream().createStreamAccess = async () => {};

    expect(await worker.text(MAIN)).toBe(scrubbed(markedBackup));
  });

  // T-401 (F-05): backup token requests carry the headers of the page's GQL requests; the newest integrity token wins
  test("backup token requests carry the page's GQL headers", async () => {
    const worker = setup();
    twoTypes(worker);
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-midroll.m3u8"));
    worker.send("setIntegrity", JSON.stringify({ token: "INTEGRITY" }));
    const page = { "Client-Integrity": "PAGE_INTEGRITY", "X-Device-Id": "DEVICE_ID", Authorization: "OAuth OAUTH", "Client-Version": "CLIENT_VERSION", "Client-Session-Id": "SESSION_ID" };
    worker.send("setGqlHeaders", page);
    await worker.text(USHER);
    await worker.text(MAIN);
    await settle(() => worker.twitch.callsOf("gql").length === 2);

    const gql = worker.twitch.callsOf("gql");
    expect(gql).toHaveLength(2);
    for (const call of gql) {
      expect(call.headers).toMatchObject({
        "client-id": "kimne78kx3ncx6brgo4mv6wki5h1ko",
        "client-integrity": "PAGE_INTEGRITY",
        "x-device-id": "DEVICE_ID",
        authorization: "OAuth OAUTH",
        "client-version": "CLIENT_VERSION",
        "client-session-id": "SESSION_ID",
      });
    }
    expect(worker.player.integrityToken).toBe("PAGE_INTEGRITY");
  });

  // F-41 (T-848): logged in, autoplay~anon's token request carries the page's headers but Authorization, autoplay's all
  test("autoplay~anon: the page's GQL headers but Authorization; autoplay with them all", async () => {
    const worker = setup();
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE] });
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-midroll.m3u8"));
    const page = { "Client-Integrity": "PAGE_INTEGRITY", "X-Device-Id": "DEVICE_ID", Authorization: "OAuth OAUTH", "Client-Version": "CLIENT_VERSION", "Client-Session-Id": "SESSION_ID" };
    worker.send("setGqlHeaders", page);
    await worker.text(USHER);
    await worker.text(MAIN);
    await settle(() => worker.twitch.callsOf("gql").length === 4);

    const gql = worker.twitch.callsOf("gql");
    const variables = (call: (typeof gql)[number]) => JSON.parse(call.body!).variables;
    const autoplay = gql.filter((call) => variables(call).playerType === StreamType.AUTOPLAY);
    expect(autoplay).toHaveLength(2);
    expect(autoplay.map((call) => variables(call).platform)).toEqual(["android", "android"]);
    const [anonymous, viewer] = autoplay[0].headers.authorization ? [autoplay[1], autoplay[0]] : autoplay;
    expect(anonymous.headers.authorization).toBeUndefined();
    expect(anonymous.headers).toMatchObject({ "client-integrity": "PAGE_INTEGRITY", "x-device-id": "DEVICE_ID", "client-version": "CLIENT_VERSION", "client-session-id": "SESSION_ID" });
    expect(viewer.headers.authorization).toBe("OAuth OAUTH");
    expect(worker.player.backupPlayerTypes().slice(-2)).toEqual(["autoplay~anon", StreamType.AUTOPLAY]);
  });

  // T-402 (F-06): once the page offers its GQL bridge, backup token requests go through the page
  test("with the page's GQL bridge, backup token requests go to the page and its answers give the tokens", async () => {
    const worker = setup();
    twoTypes(worker);
    const clean = fixture("m3u8/backup-clean.m3u8");
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-midroll.m3u8"));
    worker.twitch.mediaPlaylist(FRONTPAGE, clean);
    worker.send("setGqlBridge", true);
    await worker.text(USHER);
    await worker.text(MAIN);
    const gqlRequests = () => worker.posted.filter((m) => m.type === "gqlRequest");
    await settle(() => gqlRequests().length === 2);

    expect(gqlRequests().map((r) => JSON.parse(r.body).variables.playerType)).toEqual([StreamType.FRONTPAGE, StreamType.PICTURE]);
    expect(gqlRequests()[0].headers).toMatchObject({ "Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko" });
    expect(worker.twitch.callsOf("gql")).toEqual([]);
    for (const request of gqlRequests()) {
      const type = JSON.parse(request.body).variables.playerType;
      const token = { data: { streamPlaybackAccessToken: { value: tokenFor(type), signature: sigFor(type), __typename: "PlaybackAccessToken" } } };
      worker.send("gqlResponse", { id: request.id, status: 200, body: JSON.stringify(token) });
    }
    await settle(() => worker.player.currentStream().serverList.length === 3);
    expect(await worker.text(MAIN)).toBe(clean);
    expect(worker.twitch.callsOf("usher").map((c) => new URL(c.url).searchParams.get("token"))).toEqual(["PAGE_TOKEN", tokenFor(StreamType.FRONTPAGE), tokenFor(StreamType.PICTURE)]);
  });

  // T-408 (F-12): with forcePopoutToken, parent_domains leaves the page's usher request, and so the backups' requests
  test("parent_domains is removed from the page's usher request and the backups' usher requests", async () => {
    const page = "https://usher.ttvnw.net/api/v2/channel/hls/channel.m3u8?parent_domains=example.com,other.example&token=PAGE_TOKEN&sig=PAGE_SIG&supported_codecs=avc1";
    const worker = setup();
    twoTypes(worker);
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-midroll.m3u8"));
    expect(await worker.text(page)).toBe(masterFor(""));
    await worker.text(MAIN);
    await settle(() => worker.twitch.callsOf("usher").length === 3);

    const usher = worker.twitch.callsOf("usher");
    expect(usher[0].url).toBe("https://usher.ttvnw.net/api/v2/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG&supported_codecs=avc1");
    expect(usher.map((call) => new URL(call.url).searchParams.has("parent_domains"))).toEqual([false, false, false]);
  });

  test("with forcePopoutToken off, parent_domains stays", async () => {
    const page = "https://usher.ttvnw.net/api/channel/hls/channel.m3u8?parent_domains=example.com&token=PAGE_TOKEN&sig=PAGE_SIG";
    const worker = setup();
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", forcePopoutToken: false });
    await worker.text(page);
    expect(worker.twitch.callsOf("usher").map((c) => c.url)).toEqual([page]);
  });

  test("quality and integrity messages reach the player", () => {
    const worker = setup();
    worker.send("setQuality", "720p60");
    worker.send("setIntegrity", JSON.stringify({ token: "INTEGRITY" }));
    expect(worker.player.quality).toBe("720p60");
    expect(worker.player.integrityToken).toBe("INTEGRITY");
  });

  // T-601 (F-15): the page answers a reload; when it found no player, the worker pauses and plays instead
  test("reloadResult: a failed reload falls back to pause/play, a done one does not", () => {
    const worker = setup();
    worker.send("reloadResult", { ok: true });
    expect(worker.posted.filter((m) => m.type === "pause")).toEqual([]);
    worker.send("reloadResult", { ok: false });
    expect(worker.posted.filter((m) => m.type === "pause")).toEqual([{ type: "pause" }]);
  });

  test("with reloadAfterAd, the end of an ad break asks the page for a reload", async () => {
    const worker = setup();
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", reloadAfterAd: true, backupPlayerTypes: [], lowQualityFallback: false });
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-midroll.m3u8"));
    await worker.text(USHER);
    await worker.text(MAIN);
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-live-ts.m3u8"));
    await worker.text(MAIN);
    expect(worker.posted.filter((m) => m.type === "pause" || m.type === "reload")).toEqual([{ type: "pause" }, { type: "reload" }]);
  });

  // T-809 (F-21): E6 at the break edges behind pausePlayOnBreaks (default off since T-809; on before)
  const breakEdges = async (settings: Record<string, unknown>, productDefaults = false) => {
    const worker = createWorkerScope(undefined, { productDefaults });
    worker.twitch.master("channel", masterFor(""));
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [], lowQualityFallback: false, ...settings });
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-midroll.m3u8"));
    await worker.text(USHER);
    await worker.text(MAIN);
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-live-ts.m3u8"));
    await worker.text(MAIN);
    return worker.posted.filter((m) => m.type === "pause" || m.type === "play").map((m) => m.type);
  };

  test("no pause or play at the break edges by default", async () => {
    expect(await breakEdges({}, true)).toEqual([]);
  });

  test("pausePlayOnBreaks on: pause and play at the start and the end of a break", async () => {
    expect(await breakEdges({ pausePlayOnBreaks: true })).toEqual(["pause", "play", "play", "pause", "play", "play"]);
  });

  test("pausePlayOnBreaks off: no pause or play at the break edges", async () => {
    expect(await breakEdges({ pausePlayOnBreaks: false })).toEqual([]);
  });

  test("pausePlayOnBreaks off: a failed reload still falls back to pause/play", () => {
    const worker = setup();
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", pausePlayOnBreaks: false });
    worker.send("reloadResult", { ok: false });
    expect(worker.posted.filter((m) => m.type === "pause")).toEqual([{ type: "pause" }]);
  });
});

// T-405: the backup chain walks the player types of F-09; autoplay (platform android) only with lowQualityFallback
describe("backup player types", () => {
  // F-09; picture-by-picture (360p) after the types that give 720p since T-819
  // F-43: channel_home_live and dashboard after site
  const DEFAULT_ORDER = ["site", "channel_home_live", "dashboard", "popout", "frontpage", "mobile_web", "embed", "picture-by-picture", "autoplay"];

  const breakWith = (backups: Record<string, string | null>, main = fixture("m3u8/media-ssai-midroll.m3u8")) => {
    const worker = createWorkerScope();
    worker.twitch.master("channel", masterFor(""));
    worker.twitch.mediaPlaylist(MAIN, main);
    for (const [type, playlist] of Object.entries(backups)) {
      if (type === "site") continue; // the page's master: its variant is MAIN, which has the ad
      worker.twitch.master("channel", masterFor(`${type}-`), type);
      if (playlist) worker.twitch.mediaPlaylist(`${HOST}${type}-chunked.m3u8`, playlist);
    }
    return worker;
  };

  test("the first poll requests a token for every type, in the F-09 order, autoplay with platform android", async () => {
    const worker = breakWith({});
    await worker.text(USHER);
    await worker.text(MAIN);
    await settle(() => worker.twitch.callsOf("gql").length === DEFAULT_ORDER.length);

    const gql = worker.twitch.callsOf("gql");
    expect(gql.map((c) => c.playerType)).toEqual(DEFAULT_ORDER);
    const platforms = gql.map((c) => JSON.parse(c.body!).variables.platform);
    expect(platforms).toEqual(["web", "web", "web", "web", "web", "web", "web", "web", "android"]);
  });

  test("site with ads and popout clean: the popout playlist replaces the main one", async () => {
    const clean = fixture("m3u8/backup-clean.m3u8");
    const worker = breakWith({ site: null, popout: clean, frontpage: clean });
    await worker.text(USHER);
    await worker.text(MAIN);
    await settle(() => worker.player.currentStream().serverList.length >= 3);

    expect(await worker.text(MAIN)).toBe(clean);
    const media = worker.twitch.callsOf("media").map((c) => c.url.replace(HOST, ""));
    // F-26: site gave none (no master), so the types after it are asked together
    expect(media.slice(2)).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8"]);
  });

  // T-203: breaks whose segments carry no title or URI marker (B-035). F-38 off: the numeric midroll's ad is over (its
  // live source after the ad, 2 live segments after it), which F-38 releases (the next test)
  test.each(["media-midroll-numeric.m3u8", "media-preroll-ft.m3u8"])("%s: the popout backup replaces the main playlist", async (name) => {
    const clean = fixture("m3u8/backup-clean.m3u8");
    const worker = breakWith({ site: null, popout: clean }, fixture(`m3u8/${name}`));
    await worker.text(USHER);
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", earlyAdRelease: false });
    await worker.text(MAIN);
    await settle(() => worker.player.currentStream().serverList.length >= 2);

    expect(await worker.text(MAIN)).toBe(clean);
  });

  // F-38 (T-849): a stitched ad over, with 2 live segments after it, goes to the player without the ad block
  test("media-midroll-numeric.m3u8: the main playlist released, its 2 live segments after the ad", async () => {
    const clean = fixture("m3u8/backup-clean.m3u8");
    const worker = breakWith({ site: null, popout: clean }, fixture("m3u8/media-midroll-numeric.m3u8"));
    await worker.text(USHER);
    const given = await worker.text(MAIN);
    expect(given).toContain("#EXT-X-MEDIA-SEQUENCE:2006");
    expect(given.split("\n").filter((line) => line.startsWith("#EXTINF"))).toEqual(["#EXTINF:2.000,live", "#EXTINF:2.000,live"]);
    expect(given).not.toContain("twitch-stitched-ad");
  });

  // T-204: a backup that announces its own break (B-034, B-036) is not clean: the next type is tried
  test("popout announcing its own break and frontpage clean: the frontpage playlist replaces the main one", async () => {
    const clean = fixture("m3u8/backup-clean.m3u8");
    const worker = breakWith({ site: null, popout: fixture("m3u8/backup-announced-break.m3u8"), frontpage: clean });
    await worker.text(USHER);
    await worker.text(MAIN);
    await settle(() => worker.player.currentStream().serverList.length >= 3);

    expect(await worker.text(MAIN)).toBe(clean);
    const media = worker.twitch.callsOf("media").map((c) => c.url.replace(HOST, ""));
    expect(media.slice(2)).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8"]);
  });

  test("every backup announcing its own break: their live segments replace the ads, their announcement stays out", async () => {
    const announced = fixture("m3u8/backup-announced-break.m3u8");
    const main = fixture("m3u8/media-ssai-midroll.m3u8");
    const worker = breakWith({ site: null, popout: announced, frontpage: announced });
    await worker.text(USHER);
    await worker.text(MAIN);
    await settle(() => worker.player.currentStream().serverList.length >= 3);

    const delivered = await worker.text(MAIN);
    expect(uris(delivered)).toEqual(["live-2000.ts", "live-2001.ts", "live-2002.ts", "backup-3003.ts", "backup-3004.ts", "backup-3005.ts", "live-2006.ts", "live-2007.ts"]);
    // the only lines not taken from the main playlist (its ad URLs emptied, F-50) are the three backup URIs
    expect(delivered.split("\n").filter((line) => !scrubbed(main).includes(line))).toEqual([3003, 3004, 3005].map((n) => `https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/backup-${n}.ts`));
  });

  test("without lowQualityFallback, autoplay is not requested", async () => {
    const worker = breakWith({});
    await worker.text(USHER);
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", lowQualityFallback: false } as any);
    await worker.text(MAIN);
    await settle(() => worker.twitch.callsOf("gql").length === DEFAULT_ORDER.length - 1);
    await Bun.sleep(5);

    expect(worker.twitch.callsOf("gql").map((c) => c.playerType)).toEqual(DEFAULT_ORDER.slice(0, -1));
  });
});

// T-406 (F-10): the type that gave the last clean backup is tried first (never autoplay); a type that returned ads,
// or announced its own break, is skipped for 5 s. site is left out: its backup is the main playlist's own URL.
describe("pinned and contaminated backup types", () => {
  const clean = fixture("m3u8/backup-clean.m3u8");
  const ads = fixture("m3u8/backup-ads.m3u8");
  const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
  const live = fixture("m3u8/media-live-ts.m3u8");
  const T0 = new Date("2026-10-08T12:00:00.000Z").getTime();

  afterEach(() => setSystemTime());

  const breakWith = async (backups: Record<string, string>, settings: Record<string, unknown>, ...main: string[]) => {
    const worker = createWorkerScope();
    worker.twitch.master("channel", masterFor(""));
    worker.twitch.mediaPlaylist(MAIN, ...main);
    for (const [type, playlist] of Object.entries(backups)) {
      worker.twitch.master("channel", masterFor(`${type}-`), type);
      worker.twitch.mediaPlaylist(`${HOST}${type}-chunked.m3u8`, playlist);
    }
    await worker.text(USHER);
    // F-40 off unless a test sets it: these tests count one master per type (F-40's second master has its own tests)
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: Object.keys(backups), lowQualityFallback: false, holdBackupTokens: false, ...settings });
    return worker;
  };
  // media playlists fetched by one poll, without the host
  const poll = async (worker: Awaited<ReturnType<typeof breakWith>>) => {
    const before = worker.twitch.callsOf("media").length;
    const text = await worker.text(MAIN);
    return { text, media: worker.twitch.callsOf("media").slice(before).map((c) => c.url.replace(HOST, "")) };
  };
  const servers = (worker: Awaited<ReturnType<typeof breakWith>>, n: number) => settle(() => worker.player.currentStream().serverList.length >= n);

  test.each([
    [true, ["chunked.m3u8", "frontpage-chunked.m3u8"]],
    [false, ["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8"]],
  ])("pinBackupPlayerType %p: order on the next break", async (pin, expected) => {
    setSystemTime(T0);
    const worker = await breakWith({ popout: ads, frontpage: clean }, { pinBackupPlayerType: pin }, midroll, midroll, live, midroll);
    await poll(worker); // tokens requested
    await servers(worker, 3);
    expect((await poll(worker)).text).toBe(clean); // popout has ads, frontpage is clean
    await poll(worker); // live: the break is over
    await servers(worker, 3);

    setSystemTime(T0 + 6000); // popout is no longer skipped
    const next = await poll(worker);
    expect(next.text).toBe(clean);
    expect(next.media).toEqual(expected);
  });

  test("autoplay is never pinned", async () => {
    setSystemTime(T0);
    const worker = await breakWith({ popout: ads }, { lowQualityFallback: true }, midroll);
    worker.twitch.master("channel", masterFor("autoplay-"), "autoplay");
    worker.twitch.mediaPlaylist(`${HOST}autoplay-chunked.m3u8`, clean);
    await poll(worker);
    await servers(worker, 3);
    expect((await poll(worker)).text).toBe(clean); // popout has ads, autoplay is clean
    await servers(worker, 3);

    setSystemTime(T0 + 6000);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "autoplay-chunked.m3u8"]);
  });

  // T-802: a break that ended on the 360p picture-by-picture master started the next midroll on it
  test("picture-by-picture is never pinned", async () => {
    setSystemTime(T0);
    const worker = await breakWith({ popout: ads, "picture-by-picture": clean }, {}, midroll, midroll, live, midroll);
    await poll(worker);
    await servers(worker, 3);
    expect((await poll(worker)).text).toBe(clean); // popout has ads, picture-by-picture is clean
    await poll(worker); // live: the break is over
    await servers(worker, 3);

    setSystemTime(T0 + 6000);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "picture-by-picture-chunked.m3u8"]);
  });

  test("holdBackupTokens off: a type that returned ads is skipped for 5 s, with no new token, then tried again", async () => {
    setSystemTime(T0);
    // F-59 off: with it the types left out are read again on their playlists (its own tests below)
    const worker = await breakWith({ popout: ads, frontpage: fixture("m3u8/backup-announced-break.m3u8") }, { holdBackupTokens: false, recheckHeldBackups: false }, midroll);
    await poll(worker);
    await servers(worker, 3);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8"]);
    await servers(worker, 3);
    const tokens = worker.twitch.callsOf("gql").length;

    setSystemTime(T0 + 3000);
    const skipped = await poll(worker);
    expect(skipped.media).toEqual(["chunked.m3u8"]);
    await Bun.sleep(5);
    expect(worker.twitch.callsOf("gql").length).toBe(tokens);

    setSystemTime(T0 + 5001);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8"]);
  });

  // F-61 (T-866): through L2-23's midroll with no clean backup, 2.8.1 asked 360 backup tokens and main 451 in 355 s, a
  // new one per type at each poll after F-10's 5 s; a token asked inside a break lists ads (B-068, 0 of 442 logged out).
  // holdBackupTokens on (its default): each type's first master stays through its ads and is read again
  const adsBreak = async (settings: Record<string, unknown>) => {
    setSystemTime(T0);
    const worker = await breakWith({ popout: ads, frontpage: ads }, { holdBackupTokens: true, recheckHeldBackups: false, ...settings }, midroll);
    await poll(worker); // tokens requested
    await servers(worker, 3);
    await poll(worker); // both with ads: a new token each, next to the first master
    await settle(() => worker.twitch.callsOf("gql").length >= 4);
    await servers(worker, 5);
    return worker;
  };

  test.each([
    ["default", {}, 0],
    ["0 (a new token at every poll with ads)", { breakTokenIntervalMs: 0 }, 8],
    ["default, holdBackupTokens off (no master left to read)", { holdBackupTokens: false }, 8],
  ])("breakTokenIntervalMs %s: new tokens for types whose backups keep listing ads", async (_, settings, expected) => {
    const worker = await adsBreak(settings);
    const tokens = () => worker.twitch.callsOf("gql").length;
    const before = tokens();

    for (let i = 1; i <= 4; i++) {
      setSystemTime(T0 + i * 5001); // past F-10's 5 s: both types read again, ads again
      const { media } = await poll(worker);
      if (settings.holdBackupTokens !== false) expect(media).toEqual(expect.arrayContaining(["popout-chunked.m3u8", "frontpage-chunked.m3u8"]));
      await settle(() => tokens() - before >= (expected * i) / 4);
      await servers(worker, 3);
    }
    await Bun.sleep(5);
    expect(tokens() - before).toBe(expected);
  });

  test("breakTokenIntervalMs default: the next new token of a type whose backups keep listing ads at its first read 30 s or more after its last", async () => {
    const worker = await adsBreak({});
    const types = () => worker.twitch.callsOf("gql").map((c) => c.playerType);
    const before = types().length;

    setSystemTime(T0 + 29_000);
    await poll(worker);
    await Bun.sleep(5);
    expect(types().length).toBe(before);

    setSystemTime(T0 + 34_001); // past F-10's 5 s after the read at 29 s
    await poll(worker);
    await settle(() => types().length >= before + 2);
    expect(types().slice(before).sort()).toEqual(["frontpage", "popout"]);
  });

  // F-53 (T-854): a break only autoplay served after 4 source types had ads starts the next break with autoplay
  test.each([
    [true, ["chunked.m3u8", "autoplay-chunked.m3u8"]],
    [false, ["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8", "embed-chunked.m3u8", "mobile_web-chunked.m3u8", "autoplay-chunked.m3u8"]],
  ])("fastAutoplayFirst %p: the next break's first backup after one only autoplay served", async (fast, expected) => {
    setSystemTime(T0);
    const types = { popout: ads, frontpage: ads, embed: ads, mobile_web: ads };
    const worker = await breakWith(types, { lowQualityFallback: true, parallelBackupFetch: false, fastAutoplayFirst: fast }, midroll, midroll, live, midroll);
    worker.twitch.master("channel", masterFor("autoplay-"), "autoplay");
    worker.twitch.mediaPlaylist(`${HOST}autoplay-chunked.m3u8`, clean);
    await poll(worker);
    await servers(worker, 6);
    expect((await poll(worker)).text).toBe(clean); // every source type has ads, autoplay is clean
    await poll(worker); // live: the break is over
    await servers(worker, 6);

    setSystemTime(T0 + 6000);
    const next = await poll(worker);
    expect(next.text).toBe(clean);
    expect(next.media).toEqual(expected);
  });

  // F-40 (T-848): the type's first master stays next to the new token's; after F-10's 5 s both are read, the first one
  // first (F-38 can release it), each new token replacing the one before it
  test("holdBackupTokens on: a type that returned ads keeps its first master next to the new token's, two at most", async () => {
    setSystemTime(T0);
    // F-61 off: a new token at every read with ads (F-61 spaces them, its own tests above)
    const worker = await breakWith({ popout: ads }, { holdBackupTokens: true, breakTokenIntervalMs: 0 }, midroll);
    await poll(worker);
    await servers(worker, 1);
    const first = worker.player.currentStream().getStreamByStreamType("popout")[0];
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8"]);
    await servers(worker, 2);
    const asked = worker.twitch.callsOf("gql").length;

    setSystemTime(T0 + 5001);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "popout-chunked.m3u8"]);
    await settle(() => worker.twitch.callsOf("gql").length > asked);
    await Bun.sleep(5);
    const kept = worker.player.currentStream().getStreamByStreamType("popout");
    expect(kept).toHaveLength(2);
    expect(kept[0]).toBe(first);
  });

  // F-59 (T-863): with every type left out by F-10, the full-quality backups this break found with ads are read again on
  // the playlist they already have (no new token); one is served after two reads in a row without ads whose newest
  // segment moved, and is then tried first
  const advanced = clean
    .replace("#EXT-X-MEDIA-SEQUENCE:3000", "#EXT-X-MEDIA-SEQUENCE:3001")
    .replace(/#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:10:00.000Z\n#EXTINF:2.000,live\n\S+backup-3000.ts\n/, "")
    .replace(/\n?$/, "\n#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:10:14.000Z\n#EXTINF:2.000,live\nhttps://edge.j.cloudfront.hls.ttvnw.net/v1/segment/backup-3007.ts\n");
  const heldServed = (worker: Awaited<ReturnType<typeof breakWith>>) => worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "heldBackupServed").map((m) => m.event.playerType);
  const heldBreak = async (settings: Record<string, unknown>, popout: string[]) => {
    setSystemTime(T0);
    const worker = await breakWith({ popout: ads, frontpage: ads }, settings, midroll);
    worker.twitch.mediaPlaylist(`${HOST}popout-chunked.m3u8`, ...popout);
    await poll(worker); // tokens requested
    await servers(worker, 3);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8"]); // both with ads
    await servers(worker, 3);
    return worker;
  };

  test.each([
    ["default on", {}],
    ["on", { recheckHeldBackups: true }],
  ])("recheckHeldBackups %s: a held backup whose own ad ended is served after two reads without ads, with no new token, then tried first", async (_, settings) => {
    expect(advanced).toContain("backup-3007.ts");
    expect(advanced).not.toContain("backup-3000.ts");
    const worker = await heldBreak(settings, [ads, clean, advanced]);
    const tokens = worker.twitch.callsOf("gql").length;

    setSystemTime(T0 + 2000); // both left out by F-10: read again on their playlists
    const first = await poll(worker);
    expect(first.media).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8"]);
    expect(first.text).not.toContain("backup-3006.ts"); // one read without ads is not enough
    expect(heldServed(worker)).toEqual([]);

    setSystemTime(T0 + 4000);
    const second = await poll(worker);
    expect(second.media).toEqual(["chunked.m3u8", "popout-chunked.m3u8", "frontpage-chunked.m3u8"]);
    expect(second.text).toContain("backup-3007.ts");
    expect(second.text).not.toContain("adsquared");
    expect(heldServed(worker)).toEqual(["popout"]);
    await Bun.sleep(5);
    expect(worker.twitch.callsOf("gql").length).toBe(tokens);

    setSystemTime(T0 + 4500); // still inside F-10's 5 s, but served: tried first
    const next = await poll(worker);
    expect(next.media).toEqual(["chunked.m3u8", "popout-chunked.m3u8"]);
    expect(next.text).toContain("backup-3007.ts");
  });

  test("recheckHeldBackups with holdBackupTokens on: the held token's backup is the one read again, served and read first", async () => {
    const worker = await heldBreak({ holdBackupTokens: true, recheckHeldBackups: true }, [ads, clean, advanced]);
    const first = worker.player.currentStream().getStreamByStreamType("popout")[0];
    setSystemTime(T0 + 2000);
    await poll(worker);
    setSystemTime(T0 + 4000);
    expect((await poll(worker)).text).toContain("backup-3007.ts");
    expect(heldServed(worker)).toEqual(["popout"]);
    expect(worker.player.currentStream().getStreamByStreamType("popout")[0]).toBe(first);
    setSystemTime(T0 + 4500);
    const next = await poll(worker);
    expect(next.media).toEqual(["chunked.m3u8", "popout-chunked.m3u8"]);
    expect(next.text).toContain("backup-3007.ts");
  });

  test("recheckHeldBackups: two reads without ads whose newest segment did not move serve nothing", async () => {
    const worker = await heldBreak({ recheckHeldBackups: true }, [ads, clean, clean]);
    setSystemTime(T0 + 2000);
    await poll(worker);
    setSystemTime(T0 + 4000);
    const second = await poll(worker);
    expect(second.text).not.toContain("backup-3006.ts");
    expect(heldServed(worker)).toEqual([]);
  });

  test("recheckHeldBackups off: the types left out by F-10 are not read", async () => {
    const worker = await heldBreak({ recheckHeldBackups: false }, [ads, clean, advanced]);
    setSystemTime(T0 + 2000);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8"]);
    setSystemTime(T0 + 4000);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8"]);
    expect(heldServed(worker)).toEqual([]);
    expect(worker.posted.some((m) => m.type === "purpleEvent" && m.event.type === "heldRecheck")).toBe(false);
  });

  test("recheckHeldBackups: a held backup whose playlist request fails is dropped; at most HELD_RECHECK_MAX are read per poll", async () => {
    expect(HELD_RECHECK_MAX).toBe(4);
    const worker = await heldBreak({ recheckHeldBackups: true }, [ads, clean, advanced]);
    (worker.twitch as any).media.delete(`${HOST}frontpage-chunked.m3u8`); // its playlist now answers 404
    const failed = () => worker.twitch.callsOf("unknown").filter((c) => c.url === `${HOST}frontpage-chunked.m3u8`).length;
    setSystemTime(T0 + 2000);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8"]);
    expect(failed()).toBe(1);
    setSystemTime(T0 + 4000);
    expect((await poll(worker)).media).toEqual(["chunked.m3u8", "popout-chunked.m3u8"]);
    expect(failed()).toBe(1);
    expect(heldServed(worker)).toEqual(["popout"]);
  });
});

// T-502 (F-14): ad segments no backup replaced stay in the playlist; the worker answers their requests with the blank
// segment (BLANK_MP4), so Twitch never gets them
describe("blank segments", () => {
  const preroll = fixture("m3u8/media-ssai-preroll.m3u8");
  const AD = "https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/adsquared/ad-1000.ts";
  const T0 = new Date("2026-10-08T12:00:00.000Z").getTime();

  afterEach(() => setSystemTime());

  // the main playlist and both backups each inside their own preroll: no live segment to merge
  const prerollEverywhere = async (settings: Record<string, unknown> = {}) => {
    const worker = setup();
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(MAIN, preroll);
    worker.twitch.mediaPlaylist(FRONTPAGE, preroll.replaceAll("/adsquared/ad-", "/adsquared/fp-"));
    worker.twitch.mediaPlaylist(PICTURE, preroll.replaceAll("/adsquared/ad-", "/adsquared/pp-"));
    const backupPlayerTypes = [StreamType.FRONTPAGE, StreamType.PICTURE];
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", debug: true, backupPlayerTypes, lowQualityFallback: false, ...settings });
    await worker.text(USHER);
    return worker;
  };
  const blankEvents = (worker: WorkerHarness) => worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "blankInserted").map((m) => m.event.count);
  const adRequests = (worker: WorkerHarness) => worker.twitch.calls.filter((c) => c.url === AD);

  test("every backup in its own preroll: the playlist keeps its lines, the ad URIs get the blank segment, Twitch gets none", async () => {
    const worker = await prerollEverywhere();
    // every line but the ad's DATERANGE lines (F-20, default on)
    expect(await worker.text(MAIN)).toBe(stripAdDateranges(preroll));
    await settle(() => worker.player.currentStream().serverList.length >= 3);
    expect(await worker.text(MAIN)).toBe(stripAdDateranges(preroll));

    const response = await worker.fetch(AD);
    expect((await response.arrayBuffer()).byteLength).toBe(1137);
    expect(adRequests(worker)).toEqual([]);
    expect(blankEvents(worker)).toEqual([6]);
  });

  // F-37 (T-841, #114): after a break whose ad segments reached the player blank, the player's audio went on where it
  // was and its video 40 s further (the hole), and the playhead stood for minutes with 32 s buffered (Firefox 161,
  // 2026-11-27): the first playlist without blank segments restarts the player (E6's pause and play), once
  describe("the break's end after blank segments (restartAfterBlank)", () => {
    const live = fixture("m3u8/media-live-ts.m3u8");
    const restarts = (worker: WorkerHarness) => worker.posted.filter((m) => m.type === "pause" || m.type === "play").map((m) => m.type);
    const events = (worker: WorkerHarness) => worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "blankRestart").map((m) => m.event.count);
    // pausePlayOnBreaks off, as in the product: E6 at the break's edges would pause and play too
    const blankBreak = async (settings: Record<string, unknown> = {}, fetched = 2) => {
      const worker = await prerollEverywhere({ pausePlayOnBreaks: false, restartOnSequenceBack: false, restartOnRepeat: false, ...settings });
      await worker.text(MAIN);
      for (let i = 0; i < fetched; i++) await (await worker.fetch(AD)).arrayBuffer();
      worker.twitch.mediaPlaylist(MAIN, live);
      return worker;
    };

    test("blank segments fetched, then the page's playlist without ads: one pause and play, told with the count", async () => {
      const worker = await blankBreak();
      expect(restarts(worker)).toEqual([]);
      expect(await worker.text(MAIN)).toBe(live);
      await Bun.sleep(5);
      expect(restarts(worker)).toEqual(["pause", "play", "play"]);
      expect(events(worker)).toEqual([2]);
      expect(await worker.text(MAIN)).toBe(live);
      await Bun.sleep(5);
      expect(restarts(worker)).toEqual(["pause", "play", "play"]);
    });

    test("no blank segment fetched by the player, or restartAfterBlank off: no restart", async () => {
      const none = await blankBreak({}, 0);
      await none.text(MAIN);
      await Bun.sleep(5);
      expect(restarts(none)).toEqual([]);
      const off = await blankBreak({ restartAfterBlank: false });
      await off.text(MAIN);
      await Bun.sleep(5);
      expect(restarts(off)).toEqual([]);
      expect(events(off)).toEqual([]);
    });

    test("a blank segment fetched after the clean playlist (a request already on its way) starts no second restart", async () => {
      const worker = await blankBreak();
      await worker.text(MAIN);
      await (await worker.fetch(AD)).arrayBuffer();
      await worker.text(MAIN);
      await Bun.sleep(5);
      expect(events(worker)).toEqual([2]);
    });
  });

  // F-54 (T-855): polls whose playlist lists only blank segments, while a type gave no backup for another reason than
  // ads, ask the page to reload the player; not when every type had ads (a new session gets its own ad, B-065)
  describe("the player reloaded after polls with only blank segments (earlyReloadPolls)", () => {
    const reloads = (worker: WorkerHarness) => worker.posted.filter((m) => m.type === "reload").length;
    const told = (worker: WorkerHarness) => worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "earlyReload").length;
    // frontpage in its own preroll; picture-by-picture with no master (usher 404) unless `pictureMaster`
    const blankPolls = async (polls: number, settings: Record<string, unknown> = {}, pictureMaster = false) => {
      const worker = setup();
      worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
      if (pictureMaster) worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
      worker.twitch.mediaPlaylist(MAIN, preroll);
      worker.twitch.mediaPlaylist(FRONTPAGE, preroll.replaceAll("/adsquared/ad-", "/adsquared/fp-"));
      worker.twitch.mediaPlaylist(PICTURE, preroll.replaceAll("/adsquared/ad-", "/adsquared/pp-"));
      worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", debug: true, backupPlayerTypes: [StreamType.FRONTPAGE, StreamType.PICTURE], lowQualityFallback: false, pausePlayOnBreaks: false, ...settings });
      await worker.text(USHER);
      await settle(() => worker.player.currentStream().serverList.length >= (pictureMaster ? 3 : 2));
      const texts = [];
      for (let i = 0; i < polls; i++) texts.push(await worker.text(MAIN));
      await Bun.sleep(5);
      return { worker, texts };
    };

    test("3 polls with only blank segments, picture-by-picture with no master: one reload, told; one per ad of the pod", async () => {
      setSystemTime(T0);
      const { worker, texts } = await blankPolls(6);
      expect(reloads(worker)).toBe(1);
      expect(told(worker)).toBe(1);
      // the playlists themselves are F-14's
      expect(texts.every((text) => text === stripAdDateranges(preroll))).toBe(true);
    });

    test("every type with ads, or earlyReloadPolls 0: no reload", async () => {
      setSystemTime(T0);
      expect(reloads((await blankPolls(6, {}, true)).worker)).toBe(0);
      expect(reloads((await blankPolls(6, { earlyReloadPolls: 0 })).worker)).toBe(0);
    });

    test("earlyReloadPolls 5: the reload at the 5th poll", async () => {
      setSystemTime(T0);
      expect(reloads((await blankPolls(4, { earlyReloadPolls: 5 })).worker)).toBe(0);
      expect(reloads((await blankPolls(5, { earlyReloadPolls: 5 })).worker)).toBe(1);
    });
  });

  // a main playlist announcing its break (B-034) is MARKED_LIVE (T-202), but its last prefetch lines point at the first
  // ad segments: on twitch.tv the player fetched them before the first poll with ad segments
  // (docs/findings/2026-10-08-page-gql-headers.md)
  test("an announced break: its prefetch lines to ad segments go and are answered blank; no backup lookup, no pause/play", async () => {
    const announced = fixture("m3u8/backup-announced-break.m3u8");
    const AD_PREFETCH = "https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/ad-3009.ts";
    const worker = setup();
    worker.twitch.mediaPlaylist(MAIN, announced);
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", debug: true });
    await worker.text(USHER);

    const delivered = await worker.text(MAIN);
    const kept = announced.split("\n").filter((l) => !l.includes("/ad-3009.ts") && !l.includes("/ad-3010.ts")).join("\n");
    expect(delivered).toBe(stripAdDateranges(kept));
    expect((await (await worker.fetch(AD_PREFETCH)).arrayBuffer()).byteLength).toBe(1137);
    expect(worker.twitch.calls.filter((c) => c.url === AD_PREFETCH)).toEqual([]);
    expect(blankEvents(worker)).toEqual([2]);
    await Bun.sleep(5);
    expect(worker.twitch.callsOf("gql")).toEqual([]);
    expect(worker.posted.filter((m) => m.type === "pause" || m.type === "play")).toEqual([]);
  });

  // T-811 (F-20): the page's ad UI started on breaks whose ad segments reached the player with their DATERANGE lines
  const adDateranges = (text: string) => text.split("\n").filter((l) => l.includes('CLASS="twitch-stitched-ad"') || l.includes('CLASS="twitch-ad-quartile"'));

  test("stripAdMarkers: blanked ad segments come without the ad's DATERANGE lines; the other lines stay", async () => {
    const worker = await prerollEverywhere({ stripAdMarkers: true });
    const delivered = await worker.text(MAIN);
    expect(adDateranges(preroll)).toHaveLength(2);
    expect(adDateranges(delivered)).toEqual([]);
    expect(delivered.split("\n")).toEqual(preroll.split("\n").filter((l) => !adDateranges(preroll).includes(l)));
    expect((await (await worker.fetch(AD)).arrayBuffer()).byteLength).toBe(1137);
  });

  test("stripAdMarkers: an announced break loses its prefetch lines to ad segments and the ad's DATERANGE lines", async () => {
    const announced = fixture("m3u8/backup-announced-break.m3u8");
    const worker = setup();
    worker.twitch.mediaPlaylist(MAIN, announced);
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", stripAdMarkers: true });
    await worker.text(USHER);
    const delivered = await worker.text(MAIN);
    expect(adDateranges(delivered)).toEqual([]);
    expect(delivered).not.toContain("/ad-3009.ts");
    expect(delivered).toContain('CLASS="twitch-session"');
  });

  // on by default since T-811's joins (docs/findings/2026-10-08-ad-ui-on-early-breaks.md)
  test("without the setting the ad's DATERANGE lines go (default on)", async () => {
    const worker = await prerollEverywhere();
    expect(adDateranges(await worker.text(MAIN))).toEqual([]);
  });

  test("stripAdMarkers off: the ad's DATERANGE lines stay", async () => {
    const worker = await prerollEverywhere({ stripAdMarkers: false });
    expect(adDateranges(await worker.text(MAIN))).toHaveLength(2);
  });

  test("stripFallback off: an announced break comes out identical (its ad URLs emptied, F-50)", async () => {
    const announced = fixture("m3u8/backup-announced-break.m3u8");
    const worker = setup();
    worker.twitch.mediaPlaylist(MAIN, announced);
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", stripFallback: false });
    await worker.text(USHER);
    expect(await worker.text(MAIN)).toBe(scrubbed(announced));
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", stripFallback: false, scrubAdUrls: false });
    expect(await worker.text(MAIN)).toBe(announced);
  });

  test("stripFallback off: the ad segments are requested from Twitch", async () => {
    const worker = await prerollEverywhere({ stripFallback: false });
    await worker.text(MAIN);
    await worker.fetch(AD);
    expect(adRequests(worker)).toHaveLength(1);
    expect(blankEvents(worker)).toEqual([]);
  });

  test("an ad URI is answered blank until 120 s after the last poll that listed it", async () => {
    setSystemTime(T0);
    const worker = await prerollEverywhere();
    await worker.text(MAIN);

    setSystemTime(T0 + 119_000);
    expect((await (await worker.fetch(AD)).arrayBuffer()).byteLength).toBe(1137);
    setSystemTime(T0 + 121_000);
    await worker.fetch(AD);
    expect(adRequests(worker)).toHaveLength(1);
  });
});

// T-407 (F-11): the backup variant follows the variant the player polls: same quality and codec family
describe("backup variant", () => {
  const EDGE = "https://edge.playlist.ttvnw.net/v1/playlist/";
  const mixed = (prefix: string) => fixture("m3u8/master-hevc.m3u8").replaceAll(EDGE, EDGE + prefix);

  test("a player on the AVC 1080p60 variant gets the backup's AVC 1080p60, not its HEVC source or its AV1 1080p60", async () => {
    const worker = createWorkerScope();
    worker.twitch.master("channel", mixed(""));
    worker.twitch.master("channel", mixed("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.mediaPlaylist(`${EDGE}1080p60.m3u8`, fixture("m3u8/media-ssai-midroll.m3u8"));
    const clean = fixture("m3u8/backup-clean.m3u8");
    for (const variant of ["chunked", "1080p60_av1", "1080p60", "720p60"]) worker.twitch.mediaPlaylist(`${EDGE}frontpage-${variant}.m3u8`, clean);
    await worker.text(USHER);
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", debug: true, backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false });

    await worker.text(`${EDGE}1080p60.m3u8`);
    await settle(() => worker.player.currentStream().serverList.length >= 2);
    expect(await worker.text(`${EDGE}1080p60.m3u8`)).toBe(clean);
    const backups = worker.twitch.callsOf("media").map((c) => c.url.replace(EDGE, "")).filter((url) => url.startsWith("frontpage-"));
    expect(backups).toEqual(["frontpage-1080p60.m3u8"]);
    // the backupUsed debug event names the variant's quality
    const used = worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "backupUsed").map((m) => m.event);
    expect(used).toMatchObject([{ playerType: StreamType.FRONTPAGE, quality: "1080p60" }]);
  });
});

// T-404 (F-08): backup usher requests reuse the page's usher request: its path and parameters, new token, sig and p
describe("backup usher request", () => {
  test("after a v2 usher request, backups use the v2 path with the page's parameters", async () => {
    const page = "https://usher.ttvnw.net/api/v2/channel/hls/channel.m3u8?supported_codecs=av1,h265,h264&play_session_id=PLAY_SESSION_ID&p=1&token=PAGE_TOKEN&sig=PAGE_SIG";
    const worker = setup();
    twoTypes(worker);
    worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    worker.twitch.mediaPlaylist(MAIN, fixture("m3u8/media-ssai-midroll.m3u8"));
    await worker.text(page);
    await worker.text(MAIN);
    await settle(() => worker.twitch.callsOf("usher").length === 3);

    const backups = worker.twitch.callsOf("usher").slice(1).map((c) => new URL(c.url));
    expect(backups.map((u) => u.pathname)).toEqual(["/api/v2/channel/hls/channel.m3u8", "/api/v2/channel/hls/channel.m3u8"]);
    expect(backups.map((u) => u.searchParams.get("token"))).toEqual(["TOKEN-frontpage", "TOKEN-picture-by-picture"]);
    for (const u of backups) {
      expect(u.searchParams.get("supported_codecs")).toBe("av1,h265,h264");
      expect(u.searchParams.get("play_session_id")).toBe("PLAY_SESSION_ID");
      expect(u.searchParams.get("p")).not.toBe("1");
    }
  });
});

// F-23 (T-817): each token's playlist numbers the stream from its own base, and the page's moves ahead of the backups'
// at each stitched midroll it gets (B-054); the player asks for the number after the last segment it fetched.
// F-27 (T-826): the page's playlist also dates a segment earlier than the backups' (B-057); EXT-X-TWITCH-LIVE-SEQUENCE
// numbers the segments alike on every token. Here the page numbers live segment L as L + 1 and dates it 1 s before the
// backups do: by date-time the same moment 1.5 segments lower on the backup
describe("backup sequence numbers", () => {
  const SEGMENTS = "https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/";
  const T0 = Date.parse("2026-10-09T02:46:00.910Z");
  const PAGE_BASE = T0 - 100 * 2000; // the page's playlist: segment 100 at T0
  const OLD_BASE = PAGE_BASE + 3000; // a backup asked before the page's last midrolls: live segment L at OLD_BASE + L x 2 s

  // `count` 2 s segments from `first`, segment n at `base` + n x 2 s and named `prefix`-n; `ads`: indexes with an ad
  // title; prefetch URIs after; `live`: the live sequence of the first segment (`first` by default, null for none)
  const playlist = (prefix: string, first: number, count: number, base: number, { ads = [] as number[], prefetch = 2, live = first as number | null } = {}) => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first}`, ...(live == null ? [] : [`#EXT-X-TWITCH-LIVE-SEQUENCE:${live}`])];
    for (let i = 0; i < count; i++) {
      const n = first + i;
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(base + n * 2000).toISOString()}`, `#EXTINF:2.000,${ads.includes(i) ? "Amazon|AD_ID" : "live"}`, `${SEGMENTS}${prefix}-${n}.ts`);
    }
    for (let p = 1; p <= prefetch; p++) lines.push(`#EXT-X-TWITCH-PREFETCH:${SEGMENTS}${prefix}-${first + count - 1 + p}.ts`);
    return lines.join("\n");
  };
  // the last number the player can fetch from a playlist: MEDIA-SEQUENCE + segments + prefetch URIs - 1
  const newest = (text: string) =>
    Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)![1]) + (text.match(/^#EXTINF:/gm) ?? []).length + (text.match(/^#EXT-X-TWITCH-PREFETCH:/gm) ?? []).length - 1;
  const mediaSequence = (text: string) => Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)![1]);
  const otherLines = (text: string) => text.split("\n").filter((line) => !line.startsWith("#EXT-X-MEDIA-SEQUENCE:"));
  // the URI the player gets for `number` (segments and prefetch URIs in order from MEDIA-SEQUENCE)
  const uriAt = (text: string, number: number) =>
    text
      .split("\n")
      .map((line) => line.replace("#EXT-X-TWITCH-PREFETCH:", ""))
      .filter((line) => line.startsWith("https://"))[number - mediaSequence(text)];

  // the page's polls in order, the frontpage backup's polls (one per poll with ads); the playlists the player got
  const polls = async (settings: Record<string, unknown>, main: string[], backup: string[], productDefaults = false) => {
    const worker = createWorkerScope(undefined, { productDefaults });
    worker.twitch.master("channel", masterFor(""));
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, ...settings });
    worker.twitch.mediaPlaylist(MAIN, ...main);
    worker.twitch.mediaPlaylist(FRONTPAGE, ...backup);
    await worker.text(USHER);
    worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.player.currentStream().createStreamAccess = async () => {};
    const out: string[] = [];
    for (let i = 0; i < main.length; i++) out.push(await worker.text(MAIN));
    return out;
  };

  const free = playlist("live", 100, 14, PAGE_BASE, { live: 99 }); // newest 113 (live 112) at T0 + 26 s, prefetch 114 and 115
  const withAds = playlist("live", 101, 16, PAGE_BASE, { ads: [14, 15], prefetch: 0, live: 100 }); // live up to 114, ads 115 and 116
  const lowerBackup = playlist("backup", 100, 14, OLD_BASE); // live 113 at T0 + 29 s, the page's 114 at T0 + 28 s; prefetch 114 and 115

  test("alignBackupSequence: a backup gets the page's numbers for the same live segments, the next one after the player's last", async () => {
    const [first, second] = await polls({ alignBackupSequence: true }, [free, withAds], [lowerBackup]);

    expect(first).toBe(free);
    expect(mediaSequence(second)).toBe(101);
    expect(newest(second)).toBeGreaterThan(newest(free));
    // the player's last number, 115, was live 114 (the page's prefetch); its next, 116, is the backup's live 115
    expect(uriAt(free, 115)).toBe(`${SEGMENTS}live-115.ts`);
    expect(uriAt(second, 116)).toBe(`${SEGMENTS}backup-115.ts`);
    expect(otherLines(second)).toEqual(otherLines(lowerBackup));
  });

  test("alignBackupSequence and alignByLiveSequence are on by default", async () => {
    const [, second] = await polls({}, [free, withAds], [lowerBackup], true);

    expect(mediaSequence(second)).toBe(101);
  });

  test("alignByLiveSequence off: by date-time the player's next number is the backup's copy of the page's newest segment", async () => {
    const [, second] = await polls({ alignBackupSequence: true, alignByLiveSequence: false }, [free, withAds], [lowerBackup]);

    // the backup's live 113 starts 1.5 page segments after the page's 113: it gets 115
    expect(mediaSequence(second)).toBe(102);
    expect(uriAt(second, 116)).toBe(`${SEGMENTS}backup-114.ts`);
  });

  test("alignByLiveSequence: without EXT-X-TWITCH-LIVE-SEQUENCE, by date-time", async () => {
    const [, second] = await polls(
      { alignBackupSequence: true },
      [playlist("live", 100, 14, PAGE_BASE, { live: null }), playlist("live", 101, 16, PAGE_BASE, { ads: [14, 15], prefetch: 0, live: null })],
      [playlist("backup", 100, 14, OLD_BASE, { live: null })],
    );

    expect(mediaSequence(second)).toBe(102);
  });

  test("alignBackupSequence off: the backup comes out as Twitch sent it, with nothing past the player's last number", async () => {
    const [, second] = await polls({ alignBackupSequence: false }, [free, withAds], [lowerBackup]);

    expect(second).toBe(lowerBackup);
    expect(newest(second)).toBe(newest(free));
  });

  test("alignBackupSequence: a backup numbered like the page's playlist comes out unchanged", async () => {
    const sameBackup = playlist("backup", 101, 14, PAGE_BASE, { live: 100 });
    const [, second] = await polls({ alignBackupSequence: true }, [free, withAds], [sameBackup]);

    expect(second).toBe(sameBackup);
  });

  test("alignBackupSequence: a poll with ads does not move the reference the last poll without ads set", async () => {
    // the page's playlist inside the break, numbering live segments 4 ahead and dating them 3 s earlier: from it the
    // shift would be 4
    const drifted = playlist("live", 101, 16, PAGE_BASE - 3000, { ads: [14, 15], prefetch: 0, live: 97 });
    const [, second, third] = await polls({ alignBackupSequence: true }, [free, drifted, drifted], [lowerBackup, playlist("backup", 101, 14, OLD_BASE)]);

    expect(mediaSequence(second)).toBe(101);
    expect(mediaSequence(third)).toBe(102);
  });

  test("alignBackupSequence: with no poll without ads before the break, the live segments before the ads are the reference", async () => {
    const [first] = await polls({ alignBackupSequence: true }, [withAds], [lowerBackup]);

    // the page's 114 is live 113, the backup's 113
    expect(mediaSequence(first)).toBe(101);
  });

  test("alignBackupSequence: the page's playlist after a break comes out untouched, and the next break takes its numbering", async () => {
    // after the first break the page numbers live segments 2 ahead (B-054), still dated 1 s before the backups
    const after = playlist("live", 120, 14, PAGE_BASE - 2000, { live: 118 });
    const nextAds = playlist("live", 121, 16, PAGE_BASE - 2000, { ads: [14, 15], prefetch: 0, live: 119 });
    const out = await polls({ alignBackupSequence: true }, [free, withAds, after, nextAds], [lowerBackup, playlist("backup", 120, 14, OLD_BASE)]);

    expect(mediaSequence(out[1])).toBe(101);
    expect(out[2]).toBe(after);
    expect(mediaSequence(out[3])).toBe(122);
  });
});

// F-24 (T-818): a pre-roll's page playlist numbers from 0 (B-029, B-039) and the backup tokens from the live sequence;
// once the page's playlist came back after the pre-roll the player, which had the backups' numbers, waited for good
describe("player restart when the numbers go back", () => {
  const SEGMENTS = "https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/";
  const T0 = Date.parse("2026-10-09T20:32:05.000Z");
  const PREROLL_BASE = T0; // the page's playlist: segment 0 at T0
  const LIVE_BASE = T0 - 34636 * 2000; // the backups: segment 34636 at T0

  const playlist = (prefix: string, first: number, count: number, base: number, { ads = [] as number[], prefetch = 2 } = {}) => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first}`];
    for (let i = 0; i < count; i++) {
      const n = first + i;
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(base + n * 2000).toISOString()}`, `#EXTINF:2.000,${ads.includes(i) ? "Amazon|AD_ID" : "live"}`, `${SEGMENTS}${prefix}-${n}.ts`);
    }
    for (let p = 1; p <= prefetch; p++) lines.push(`#EXT-X-TWITCH-PREFETCH:${SEGMENTS}${prefix}-${first + count - 1 + p}.ts`);
    return lines.join("\n");
  };
  const preroll = playlist("live", 0, 3, PREROLL_BASE, { ads: [0, 1, 2], prefetch: 0 });
  const prerollGoingOn = playlist("live", 0, 8, PREROLL_BASE, { ads: [0, 1, 2, 3, 4, 5, 6, 7], prefetch: 0 });
  const backup = playlist("backup", 34636, 14, LIVE_BASE - 26000);
  const backupLater = playlist("backup", 34638, 14, LIVE_BASE - 26000);
  const afterPreroll = playlist("live", 9, 15, PREROLL_BASE);

  // the page's polls in order with the product defaults (E6 at the break edges off), the frontpage backup's polls
  const run = async (settings: Record<string, unknown>, main: string[], backups: string[]) => {
    const worker = createWorkerScope(undefined, { productDefaults: true });
    worker.twitch.master("channel", masterFor(""));
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, prewarmAtLoad: false, ...settings });
    worker.twitch.mediaPlaylist(MAIN, ...main);
    worker.twitch.mediaPlaylist(FRONTPAGE, ...backups);
    await worker.text(USHER);
    worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.player.currentStream().createStreamAccess = async () => {};
    const out: string[] = [];
    for (let i = 0; i < main.length; i++) out.push(await worker.text(MAIN));
    return { out, edges: worker.posted.filter((m) => m.type === "pause" || m.type === "play").map((m) => m.type) };
  };

  test("the page's playlist after a pre-roll the player got on a backup: pause and play once", async () => {
    const { out, edges } = await run({}, [preroll, prerollGoingOn, afterPreroll], [backup, backupLater]);

    expect(out[2]).toBe(afterPreroll);
    expect(edges).toEqual(["pause", "play", "play"]);
  });

  test("restartOnSequenceBack off: no pause or play", async () => {
    const { edges } = await run({ restartOnSequenceBack: false }, [preroll, prerollGoingOn, afterPreroll], [backup, backupLater]);

    expect(edges).toEqual([]);
  });

  test("a midroll whose backup gets the page's numbers: no pause or play at its edges", async () => {
    const PAGE_BASE = T0 - 100 * 2000;
    const free = playlist("live", 100, 14, PAGE_BASE);
    const withAds = playlist("live", 101, 16, PAGE_BASE, { ads: [14, 15], prefetch: 0 });
    const lowerBackup = playlist("backup", 100, 14, PAGE_BASE + 3000);
    const freeAgain = playlist("live", 103, 14, PAGE_BASE);
    const { out, edges } = await run({}, [free, withAds, freeAgain], [lowerBackup]);

    expect(out[2]).toBe(freeAgain);
    expect(edges).toEqual([]);
  });
});

// F-28 (T-826): soak 2026-10-31 14:38, /channel-d: the page's playlist came back after a stitched midroll numbering the
// stream 4 further ahead (B-054), listing the 4 segments the player had just fetched from the backup under the numbers
// after its last; the player fetched them again and the picture fell 8 s behind the sound
describe("player restart when it would get a segment again", () => {
  const SEGMENTS = "https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/";
  const BASE = Date.parse("2026-10-31T17:35:00.000Z") - 100 * 2000; // live segment L at BASE + L x 2 s on every token

  // `count` 2 s segments from MEDIA-SEQUENCE `first`, numbered `ahead` past their live numbers and named by live number;
  // `ads`: indexes with an ad title; prefetch URIs after; `live`: false for no EXT-X-TWITCH-LIVE-SEQUENCE
  const playlist = (prefix: string, first: number, count: number, { ahead = 0, ads = [] as number[], prefetch = 2, live = true } = {}) => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first}`, ...(live ? [`#EXT-X-TWITCH-LIVE-SEQUENCE:${first - ahead}`] : [])];
    for (let i = 0; i < count; i++) {
      const l = first - ahead + i;
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(BASE + l * 2000).toISOString()}`, `#EXTINF:2.000,${ads.includes(i) ? "Amazon|AD_ID" : "live"}`, `${SEGMENTS}${prefix}-${l}.ts`);
    }
    for (let p = 1; p <= prefetch; p++) lines.push(`#EXT-X-TWITCH-PREFETCH:${SEGMENTS}${prefix}-${first - ahead + count - 1 + p}.ts`);
    return lines.join("\n");
  };
  const free = playlist("live", 100, 14); // live 100 to 113, prefetch 114 and 115
  const withAds = playlist("live", 101, 16, { ads: [14, 15], prefetch: 0 });
  const backup = playlist("backup", 101, 14); // live 101 to 114, prefetch 115 and 116: the player's newest is 116
  const renumbered = playlist("live", 107, 14, { ahead: 4 }); // live 103 to 116 as 107 to 120, prefetch 117 and 118

  const run = async (settings: Record<string, unknown>, main: string[], backups: string[]) => {
    const worker = createWorkerScope(undefined, { productDefaults: true });
    worker.twitch.master("channel", masterFor(""));
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", debug: true, backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, prewarmAtLoad: false, ...settings });
    worker.twitch.mediaPlaylist(MAIN, ...main);
    worker.twitch.mediaPlaylist(FRONTPAGE, ...backups);
    await worker.text(USHER);
    worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.player.currentStream().createStreamAccess = async () => {};
    const out: string[] = [];
    for (let i = 0; i < main.length; i++) out.push(await worker.text(MAIN));
    return {
      out,
      pauses: worker.posted.filter((m) => m.type === "pause").length,
      repeats: worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "segmentRepeat").map((m) => m.event.count),
    };
  };

  test("the page's playlist after a break listing the backup's last segments under the next numbers: pause and play once", async () => {
    const { out, pauses, repeats } = await run({}, [free, withAds, renumbered], [backup]);

    expect(out[1]).toBe(backup);
    expect(out[2]).toBe(renumbered);
    // 117 is live 113 on the page's playlist; the player had up to live 116
    expect(repeats).toEqual([4]);
    expect(pauses).toBe(1);
  });

  test("restartOnRepeat off: no pause", async () => {
    const { pauses, repeats } = await run({ restartOnRepeat: false }, [free, withAds, renumbered], [backup]);

    expect(repeats).toEqual([]);
    expect(pauses).toBe(0);
  });

  test("the page's playlist renumbered between two of its own polls: pause and play once", async () => {
    // the player had up to 115 (live 115); now 116 is live 112
    const { pauses, repeats } = await run({}, [free, playlist("live", 105, 14, { ahead: 4 })], []);

    expect(repeats).toEqual([4]);
    expect(pauses).toBe(1);
  });

  test("the page's playlist going on after the break with the live segment after the player's: no pause", async () => {
    const after = playlist("live", 103, 14); // live 103 to 116, prefetch 117 and 118: 117 is live 117
    const { pauses, repeats } = await run({}, [free, withAds, after, playlist("live", 104, 14)], [backup]);

    expect(repeats).toEqual([]);
    expect(pauses).toBe(0);
  });

  // soak 2026-10-31 15:16: after a preroll the page numbers from 0 (B-029); a playlist numbering the stream thousands
  // higher does not list the number after the player's at all
  test("a playlist that does not list the number after the player's: no pause", async () => {
    const { pauses, repeats } = await run({}, [playlist("live", 10, 14, { ahead: -2427 }), playlist("live", 2440, 14)], []);

    expect(repeats).toEqual([]);
    expect(pauses).toBe(0);
  });

  test("without EXT-X-TWITCH-LIVE-SEQUENCE: no pause", async () => {
    const { pauses } = await run(
      {},
      [playlist("live", 100, 14, { live: false }), playlist("live", 101, 16, { ads: [14, 15], prefetch: 0, live: false }), playlist("live", 107, 14, { ahead: 4, live: false })],
      [playlist("backup", 101, 14, { live: false })],
    );

    expect(pauses).toBe(0);
  });
});

// F-65 (T-881, #114): with markStitches, an EXT-X-DISCONTINUITY in place of F-28's pause and play. The player here asks
// for the number after its last one through the hooked fetch, as twitch.tv's does
describe("the stitch marked in place of a restart (markStitches)", () => {
  const SEGMENTS = "https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/";
  const MARK = "#EXT-X-DISCONTINUITY";
  const T0 = Date.parse("2026-12-26T17:00:00.000Z");
  const iso = (live: number) => new Date(T0 + live * 2000).toISOString();
  const segment = (name: string, live: number, title = "live") => [`#EXT-X-PROGRAM-DATE-TIME:${iso(live)}`, `#EXTINF:2.000,${title}`, `${SEGMENTS}${name}-${live}.ts`];
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const head = (first: number, live: number | null) => ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first}`, ...(live == null ? [] : [`#EXT-X-TWITCH-LIVE-SEQUENCE:${live}`])];
  const flow = (name: string, from: number, to: number, ahead = 0) => [...head(from + ahead, from), ...range(from, to).flatMap((n) => segment(name, n))].join("\n");
  // a midroll over live 108 to 110, with one ad segment more: the page then numbers the stream one further ahead (B-054)
  const ads = (count: number) => [
    `#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${iso(108)}",DURATION=6.000`,
    `#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="${iso(108)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="Amazon|AD"`,
    MARK,
    ...range(0, count - 1).flatMap((i) => segment("ad", 108 + Math.min(i, 2.9), "Amazon|AD")),
  ];
  const inBreak = [...head(100, 100), ...range(100, 107).flatMap((n) => segment("page", n)), ...ads(3)].join("\n");
  // Twitch holds the ad block in front of the live segments (B-066): Purple gives this one without it (F-38). `ahead`:
  // its ad segments past the 3 live ones it covers
  const held = (to: number, ahead = 1) => [...head(108, null), ...ads(3 + ahead), `#EXT-X-DATERANGE:ID="live-1",CLASS="twitch-stream-source",START-DATE="${iso(111)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"`, MARK, "#EXT-X-TWITCH-LIVE-SEQUENCE:111", ...range(111, to).flatMap((n) => segment("page", n))].join("\n");

  const run = async (settings: Record<string, unknown>, polls: { page: string; backup?: string }[]) => {
    const worker = createWorkerScope(undefined, { productDefaults: true });
    worker.twitch.master("channel", masterFor(""));
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", debug: true, backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, homeBackups: false, androidBackups: false, archiveFallback: false, prewarmAtLoad: false, ...settings });
    worker.twitch.mediaPlaylist(MAIN, ...polls.map((p) => p.page));
    worker.twitch.mediaPlaylist(FRONTPAGE, ...polls.flatMap((p) => (p.backup ? [p.backup] : [])));
    await worker.text(USHER);
    worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.player.currentStream().createStreamAccess = async () => {};
    const pauses = () => worker.posted.filter((m) => m.type === "pause").length;
    const out: string[] = [], got: string[] = [];
    let last = -1;
    for (let i = 0; i < polls.length; i++) {
      const before = pauses(), text = await worker.text(MAIN);
      out.push(text);
      if (pauses() > before) last = -1; // it starts over
      let number = Number(/MEDIA-SEQUENCE:(\d+)/.exec(text)![1]), marked = false;
      const segments = text.split("\n").flatMap((line) => {
        if (line === MARK) marked = true;
        if (line.startsWith("#") || !line) return [];
        const one = { number: number++, uri: line, marked };
        marked = false;
        return [one];
      });
      for (const s of last < 0 ? segments.slice(-1) : segments.filter((x) => x.number > last)) {
        got.push((s.marked ? "| " : "") + s.uri.split("/").pop()!.replace(".ts", ""));
        last = s.number;
        await worker.fetch(s.uri);
      }
    }
    const events = (type: string) => worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === type).map((m) => m.event.count);
    return { out, got, pauses: pauses(), marks: events("stitchMarked"), repeats: events("segmentRepeat") };
  };
  const midroll = [
    { page: flow("page", 100, 107) },
    { page: inBreak, backup: flow("backup", 103, 110) },
    { page: inBreak, backup: flow("backup", 104, 111) },
    { page: inBreak, backup: flow("backup", 107, 114) },
    { page: held(114) },
    { page: held(115) },
  ];

  test("without the setting: on", async () => {
    expect(await run({}, midroll)).toMatchObject({ marks: [1], repeats: [], pauses: 0 });
  });

  test("off: the restart at the break's end, no mark", async () => {
    const { out, pauses, marks, repeats } = await run({ markStitches: false }, midroll);

    expect(repeats).toEqual([1]);
    expect(pauses).toBe(1);
    expect(marks).toEqual([]);
    expect(out[4]).not.toContain(MARK);
  });

  test("on: the live segment that comes again at the break's end is marked once, and nothing is restarted", async () => {
    const { got, pauses, marks, repeats } = await run({ markStitches: true }, midroll);

    expect(got).toEqual(["page-107", "backup-108", "backup-109", "backup-110", "backup-111", "backup-112", "backup-113", "backup-114", "| page-114", "page-115"]);
    expect(marks).toEqual([1]);
    expect(repeats).toEqual([]);
    expect(pauses).toBe(0);
  });

  test("on, more segments again than STITCH_AGAIN_MAX: the restart, as with it off, and no mark", async () => {
    const { got, pauses, marks, repeats } = await run({ markStitches: true }, [...midroll.slice(0, 4), { page: held(114, 4) }, { page: held(115, 4) }]);

    expect(STITCH_AGAIN_MAX).toBe(1);
    expect(repeats).toEqual([4]);
    expect(pauses).toBe(1);
    expect(marks).toEqual([]);
    expect(got.slice(-2)).toEqual(["page-114", "page-115"]);
  });

  // the player downloaded less than it was given, and the next playlist lists nothing past the numbers given: F-28 goes
  // by those and sees nothing
  test("on, over the limit by what the player downloaded alone: restarted too", async () => {
    const worker = createWorkerScope(undefined, { productDefaults: true });
    worker.twitch.master("channel", masterFor(""));
    worker.send("setSettings", { whitelist: [], debug: true, backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, homeBackups: false, androidBackups: false, archiveFallback: false, prewarmAtLoad: false, alignBackupSequence: false, markStitches: true });
    worker.twitch.mediaPlaylist(MAIN, flow("page", 100, 107), inBreak, inBreak);
    worker.twitch.mediaPlaylist(FRONTPAGE, flow("backup", 106, 113), flow("backup", 104, 111, 2));
    await worker.text(USHER);
    worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.player.currentStream().createStreamAccess = async () => {};
    await worker.text(MAIN);
    await worker.text(MAIN);
    await worker.fetch(`${SEGMENTS}backup-111.ts`);

    expect(await worker.text(MAIN)).not.toContain(MARK); // number 112 is live 110 now
    expect(worker.posted.filter((m) => m.type === "pause")).toHaveLength(1);
    expect(worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "segmentRepeat").map((m) => m.event.count)).toEqual([2]);
  });

  test("on, the mark stays before the segment until the player downloads it, told once", async () => {
    const worker = createWorkerScope(undefined, { productDefaults: true });
    worker.twitch.master("channel", masterFor(""));
    worker.send("setSettings", { whitelist: [], debug: true, backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, homeBackups: false, androidBackups: false, archiveFallback: false, prewarmAtLoad: false, markStitches: true });
    worker.twitch.mediaPlaylist(MAIN, flow("page", 100, 107), inBreak, held(114), held(114), held(115));
    worker.twitch.mediaPlaylist(FRONTPAGE, flow("backup", 107, 114));
    await worker.text(USHER);
    worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.player.currentStream().createStreamAccess = async () => {};
    await worker.text(MAIN);
    await worker.text(MAIN);
    await worker.fetch(`${SEGMENTS}backup-114.ts`);
    const twice = [await worker.text(MAIN), await worker.text(MAIN)];
    for (const text of twice) expect(text.split("\n").filter((line) => line === MARK)).toHaveLength(1);
    await worker.fetch(`${SEGMENTS}page-114.ts`);

    expect(await worker.text(MAIN)).not.toContain(MARK);
    expect(worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === "stitchMarked")).toHaveLength(1);
    expect(worker.posted.filter((m) => m.type === "pause")).toHaveLength(0);
  });

  test("on, a failure of the mark leaves the blocking as it is: the backup in the break, and the restart at its end", async () => {
    const failing = (method: "mark" | "downloaded" | "given") => spyOn(StitchMarks.prototype, method).mockImplementation(() => { throw new Error("broken"); });
    const spies = [failing("mark"), failing("downloaded"), failing("given")];
    try {
      const { out, got, pauses, repeats } = await run({ markStitches: true }, midroll);

      expect(got.slice(0, 8)).toEqual(["page-107", "backup-108", "backup-109", "backup-110", "backup-111", "backup-112", "backup-113", "backup-114"]);
      expect(out.join("\n")).not.toContain("Amazon|AD");
      expect(repeats).toEqual([1]);
      expect(pauses).toBe(1);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("on, the page's playlist without ads goes out as Twitch sent it (rule 3): the restart, as with it off", async () => {
    const after = flow("page", 108, 115, 1);
    const { out, pauses, marks, repeats } = await run({ markStitches: true }, [...midroll.slice(0, 4), { page: after }]);

    expect(out[4]).toBe(after);
    expect(marks).toEqual([]);
    expect(repeats).toEqual([1]);
    expect(pauses).toBe(1);
  });
});

// F-25 (T-820): soak j 16:08, a switch to a backup token asked a moment before, whose playlist listed nothing past the
// player's newest number by date-time: the video stood still 2 s until it moved
describe("a backup that lists nothing past the player's", () => {
  const SEGMENTS = "https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/";
  const POPOUT = `${HOST}popout-chunked.m3u8`;
  const PAGE_BASE = Date.parse("2026-10-09T16:00:00.000Z") - 100 * 2000;
  const playlist = (prefix: string, first: number, count: number, { ads = [] as number[], prefetch = 2 } = {}) => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first}`];
    for (let i = 0; i < count; i++) {
      const n = first + i;
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(PAGE_BASE + n * 2000).toISOString()}`, `#EXTINF:2.000,${ads.includes(i) ? "Amazon|AD_ID" : "live"}`, `${SEGMENTS}${prefix}-${n}.ts`);
    }
    for (let p = 1; p <= prefetch; p++) lines.push(`#EXT-X-TWITCH-PREFETCH:${SEGMENTS}${prefix}-${first + count - 1 + p}.ts`);
    return lines.join("\n");
  };
  const free = playlist("live", 100, 14); // the player's newest number: 115
  const withAds = playlist("live", 101, 16, { ads: [14, 15], prefetch: 0 });
  const behind = playlist("front", 99, 14); // newest 114
  const ahead = playlist("pop", 102, 14); // newest 117

  const second = async (settings: Record<string, unknown>, frontpage: string, popout: string) => {
    const worker = createWorkerScope(undefined, { productDefaults: true });
    worker.twitch.master("channel", masterFor(""));
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE, StreamType.POPOUT], lowQualityFallback: false, prewarmAtLoad: false, ...settings });
    worker.twitch.mediaPlaylist(MAIN, free, withAds);
    worker.twitch.mediaPlaylist(FRONTPAGE, frontpage);
    worker.twitch.mediaPlaylist(POPOUT, popout);
    await worker.text(USHER);
    worker.player.currentStream().setStreamAccess(masterFor("frontpage-"), StreamType.FRONTPAGE);
    worker.player.currentStream().setStreamAccess(masterFor("popout-"), StreamType.POPOUT);
    worker.player.currentStream().createStreamAccess = async () => {};
    await worker.text(MAIN);
    return worker.text(MAIN);
  };

  test("the next type, ahead of the player, is used instead", async () => {
    expect(await second({}, behind, ahead)).toBe(ahead);
  });

  test("skipBackupBehind off: the first clean backup, as before", async () => {
    expect(await second({ skipBackupBehind: false }, behind, ahead)).toBe(behind);
  });

  test("with no backup ahead, the first clean one", async () => {
    expect(await second({}, behind, playlist("pop", 98, 14))).toBe(behind);
  });
});

// F-26 (T-823): soaks m to o, a preroll at the load: the backup of each web type had ads of its own (B-052), and the
// loop waited for one type's playlist (0.44 s, B-056) before asking the next: 2.5 to 3.6 s to the player's first playlist
describe("backup types asked together", () => {
  const SEGMENTS = "https://edge.j.cloudfront.hls.ttvnw.net/v1/segment/";
  const PAGE_BASE = Date.parse("2026-10-10T10:00:00.000Z") - 100 * 2000;
  const TYPES = [StreamType.SITE, StreamType.FRONTPAGE, StreamType.POPOUT, StreamType.EMBED];
  const playlistUrl = (type: string) => `${HOST}${type}-chunked.m3u8`;
  const playlist = (prefix: string, first: number, count: number, { ads = [] as number[], prefetch = 2 } = {}) => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first}`];
    for (let i = 0; i < count; i++) {
      const n = first + i;
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(PAGE_BASE + n * 2000).toISOString()}`, `#EXTINF:2.000,${ads.includes(i) ? "Amazon|AD_ID" : "live"}`, `${SEGMENTS}${prefix}-${n}.ts`);
    }
    for (let p = 1; p <= prefetch; p++) lines.push(`#EXT-X-TWITCH-PREFETCH:${SEGMENTS}${prefix}-${first + count - 1 + p}.ts`);
    return lines.join("\n");
  };
  const free = playlist("live", 100, 14); // the player's newest number: 115
  const withAds = playlist("live", 101, 16, { ads: [14, 15], prefetch: 0 });
  const ads = (prefix: string) => playlist(prefix, 101, 16, { ads: [14, 15], prefetch: 0 });
  const clean = (prefix: string) => playlist(prefix, 102, 14); // newest 117
  const behind = (prefix: string) => playlist(prefix, 99, 14); // newest 114

  // the poll with ads after one without; each type's playlist answered `delays[type]` ms (default 5) after it was asked
  const poll = async (settings: Record<string, unknown>, backups: Record<string, string>, delays: Record<string, number> = {}) => {
    const twitch = new FakeTwitch();
    const answer = twitch.fetch;
    const asked: string[] = [];
    let inFlight = 0;
    let peak = 0;
    twitch.fetch = async (input: any, init?: any) => {
      const type = TYPES.find((t) => String(input).startsWith(playlistUrl(t)));
      if (!type) return answer(input, init);
      asked.push(type);
      peak = Math.max(peak, ++inFlight);
      await Bun.sleep(delays[type] ?? 5);
      inFlight--;
      return answer(input, init);
    };
    const worker = createWorkerScope(twitch, { productDefaults: true });
    twitch.master("channel", masterFor(""));
    worker.player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: TYPES, lowQualityFallback: false, prewarmAtLoad: false, androidBackups: false, ...settings });
    twitch.mediaPlaylist(MAIN, free, withAds);
    for (const type of TYPES) twitch.mediaPlaylist(playlistUrl(type), backups[type]);
    await worker.text(USHER);
    for (const type of TYPES) worker.player.currentStream().setStreamAccess(masterFor(`${type}-`), type);
    const tokens: string[] = [];
    worker.player.currentStream().createStreamAccess = async (type: string) => void tokens.push(type);
    await worker.text(MAIN);
    const out = await worker.text(MAIN);
    return { out, asked, peak, tokens };
  };

  test("the first type with ads: the other types asked at once, the first clean one in F-09's order used", async () => {
    const backups = { site: ads("site"), frontpage: ads("front"), popout: clean("pop"), embed: clean("emb") };
    const { out, asked, peak } = await poll({}, backups, { popout: 30, embed: 1 });

    expect(out).toBe(backups.popout);
    expect(asked).toEqual(TYPES);
    expect(peak).toBe(3);
  });

  test("parallelBackupFetch off: one type after another, as before", async () => {
    const backups = { site: ads("site"), frontpage: ads("front"), popout: clean("pop"), embed: clean("emb") };
    const { out, asked, peak } = await poll({ parallelBackupFetch: false }, backups, { popout: 30, embed: 1 });

    expect(out).toBe(backups.popout);
    expect(asked).toEqual([StreamType.SITE, StreamType.FRONTPAGE, StreamType.POPOUT]);
    expect(peak).toBe(1);
  });

  test("the first type clean: no other type asked", async () => {
    const backups = { site: clean("site"), frontpage: clean("front"), popout: clean("pop"), embed: clean("emb") };
    const { out, asked } = await poll({}, backups);

    expect(out).toBe(backups.site);
    expect(asked).toEqual([StreamType.SITE]);
  });

  test("a clean type behind the player's waits for one ahead after it (F-25)", async () => {
    const backups = { site: ads("site"), frontpage: behind("front"), popout: ads("pop"), embed: clean("emb") };
    expect((await poll({}, backups)).out).toBe(backups.embed);
  });

  test("with none ahead, the first clean one behind (F-25)", async () => {
    const backups = { site: ads("site"), frontpage: behind("front"), popout: ads("pop"), embed: ads("emb") };
    expect((await poll({}, backups)).out).toBe(backups.frontpage);
  });

  test("holdBackupTokens off: each type asked that gave no clean backup gets a new token, also after the one used", async () => {
    const backups = { site: ads("site"), frontpage: clean("front"), popout: ads("pop"), embed: ads("emb") };
    expect((await poll({ holdBackupTokens: false }, backups)).tokens).toEqual([StreamType.SITE, StreamType.POPOUT, StreamType.EMBED]);
    expect((await poll({ parallelBackupFetch: false, holdBackupTokens: false }, backups)).tokens).toEqual([StreamType.SITE]);
  });

  // F-40 (T-848): the new tokens still come (their live segments serve the merge, E5)
  test("holdBackupTokens (default on): the same new tokens as without it", async () => {
    const backups = { site: ads("site"), frontpage: clean("front"), popout: ads("pop"), embed: ads("emb") };
    expect((await poll({}, backups)).tokens).toEqual([StreamType.SITE, StreamType.POPOUT, StreamType.EMBED]);
  });
});

// The reference script's replaceServerTimeInM3u8 puts the new response's SERVER-TIME into the master it answers from
// its cache; Purple answers each usher request with the master that request fetched (docs/research.md, "Not brought")
describe("usher master freshness", () => {
  test("a second usher request gets its own master, SERVER-TIME included, untouched", async () => {
    const worker = createWorkerScope();
    const at = (time: string) => masterFor("").replace(/(DATA-ID="SERVER-TIME",VALUE=")[0-9.]+"/, `$1${time}"`);
    const [first, second] = [at("1796598000.00"), at("1796598600.00")];
    expect(first).toContain('VALUE="1796598000.00"');
    expect(second).not.toBe(first);
    worker.twitch.master("channel", first);
    expect(await worker.text(USHER)).toBe(first);
    worker.twitch.master("channel", second);
    expect(await worker.text(USHER)).toBe(second);
  });
});
