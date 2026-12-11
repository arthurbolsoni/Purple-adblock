// F-62 (T-869): through a break no backup serves without ads, the channel's live archive (its VOD while Twitch records
// the broadcast): found at the usher request, read at the polls, the player restarted into it and out of it
import { describe, expect, setSystemTime, test } from "bun:test";
import { silenceConsole } from "../harness/console";
import { fixture } from "../harness/fixtures";
import { createWorkerScope } from "../harness/worker-scope";
import { StreamType } from "../../src/modules/stream/interface/stream.enum";
import { ARCHIVE_READ_MS } from "../../src/modules/player/player";
import { ARCHIVE_RETRY_MS } from "../../src/modules/stream/stream";

silenceConsole();

const HOST = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/";
const USHER = "https://usher.ttvnw.net/api/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG&supported_codecs=av1,h265,h264";
const MAIN = `${HOST}chunked.m3u8`;
const FRONTPAGE = `${HOST}frontpage-chunked.m3u8`;
const ARCHIVE = "https://vod.example.cloudfront.net/ARCHIVE_PATH/chunked/index-dvr.m3u8";
const ARCHIVE_BASE = "https://vod.example.cloudfront.net/ARCHIVE_PATH/chunked/";
const T0 = Date.parse("2026-12-10T12:00:00Z");

const masterFor = (prefix: string) => fixture("m3u8/master-video-weaver.m3u8").replaceAll(HOST, HOST + prefix);
const midroll = fixture("m3u8/media-ssai-midroll.m3u8");
const live = fixture("m3u8/media-live-ts.m3u8");
const archiveTs = fixture("m3u8/archive-ts.m3u8");

const settle = async (until: () => boolean) => {
  for (let i = 0; i < 50 && !until(); i++) await Bun.sleep(1);
};

// frontpage the one backup type, with ads at every read; F-10 and F-61 out of the way; E6 at the break edges off, so a
// pause/play is a restart
const boot = (settings: Record<string, unknown> = {}, archive: "recording" | "recorded" | "none" = "recording") => {
  setSystemTime(T0);
  const worker = createWorkerScope();
  worker.twitch.master("channel", masterFor(""));
  worker.twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
  worker.twitch.mediaPlaylist(FRONTPAGE, fixture("m3u8/backup-ads.m3u8"));
  if (archive !== "none") worker.twitch.archive("channel", "123", archive === "recording" ? "RECORDING" : "RECORDED");
  worker.twitch.vodMaster("123", fixture("m3u8/master-archive.m3u8"));
  worker.twitch.mediaPlaylist(ARCHIVE, archiveTs);
  worker.player.setSettings({
    whitelist: [],
    toggleProxy: false,
    proxyUrl: "",
    backupPlayerTypes: [StreamType.FRONTPAGE],
    lowQualityFallback: false,
    pausePlayOnBreaks: false,
    breakTokenIntervalMs: 0,
    recheckHeldBackups: false,
    archiveFallback: true,
    ...settings,
  });
  return worker;
};

const load = async (worker: ReturnType<typeof boot>) => {
  await worker.text(USHER);
  await settle(() => worker.player.currentStream().archive != null);
};

const events = (worker: ReturnType<typeof boot>, type: string) => worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === type).map((m) => m.event);
const archiveReads = (worker: ReturnType<typeof boot>) => worker.twitch.callsOf("media").filter((c) => c.url === ARCHIVE).length;

describe("archiveFallback (F-62)", () => {
  test("the usher request looks up the archive: its id, its VOD token and its master, with the page's codecs", async () => {
    const worker = boot();
    await load(worker);
    const calls = worker.twitch.callsOf("archive");
    expect(calls).toHaveLength(3);
    expect(JSON.parse(calls[0].body!).query).toContain('user(login: "channel")');
    expect(JSON.parse(calls[1].body!).variables).toMatchObject({ isVod: true, vodID: "123", isLive: false });
    const usher = new URL(calls[2].url);
    expect(usher.pathname).toBe("/vod/123.m3u8");
    expect(usher.searchParams.get("token")).toBe("TOKEN-vod-123");
    expect(usher.searchParams.get("sig")).toBe("SIG-vod-123");
    expect(usher.searchParams.get("supported_codecs")).toBe("av1,h265,h264");
    expect(events(worker, "archiveFound")).toEqual([expect.objectContaining({ ok: true })]);
    expect(worker.player.currentStream().archive!.urlList.map((v) => v.resolution)).toContain("1920x1080");
  });

  test("a break whose backups all list ads: the player gets the archive's newest segments, numbered after its last number, restarted into it and out of it", async () => {
    const worker = boot();
    await load(worker);
    worker.twitch.mediaPlaylist(MAIN, live, midroll, live);

    expect(await worker.text(MAIN)).toBe(live);
    const out = await worker.text(MAIN);
    // the page's playlist let the player fetch up to 1007 (1005 and two prefetch URIs): the archive's last two segments
    // are 1008 and 1009
    expect(out).toContain("#EXT-X-MEDIA-SEQUENCE:1008\n");
    expect(out.trim().split("\n").slice(-4)).toEqual(["#EXTINF:10.000,", `${ARCHIVE_BASE}4.ts`, "#EXTINF:10.000,", `${ARCHIVE_BASE}5.ts`]);
    expect(out).not.toContain("#EXT-X-PLAYLIST-TYPE");
    expect(events(worker, "archiveUsed")).toEqual([expect.objectContaining({ quality: "1080p60" })]);
    expect(events(worker, "archiveRestart").map((e) => e.count)).toEqual([1]);
    expect(worker.posted.filter((m) => m.type === "pause" || m.type === "play").map((m) => m.type)).toEqual(["pause", "play", "play"]);

    // the break is over: the page's playlist, and the player restarted out of the archive
    expect(await worker.text(MAIN)).toBe(live);
    expect(events(worker, "archiveRestart").map((e) => e.count)).toEqual([1, 0]);
  });

  test("a preroll at the load (nothing given to the player yet): the archive without a restart", async () => {
    const worker = boot();
    await load(worker);
    worker.twitch.mediaPlaylist(MAIN, midroll);
    const out = await worker.text(MAIN);
    expect(out).toContain(`${ARCHIVE_BASE}5.ts`);
    expect(events(worker, "archiveRestart")).toEqual([]);
  });

  test("the polls of one break keep the archive's numbers; its playlist is read again only ARCHIVE_READ_MS after the last read", async () => {
    const worker = boot();
    await load(worker);
    worker.twitch.mediaPlaylist(MAIN, live, midroll);
    worker.twitch.mediaPlaylist(ARCHIVE, archiveTs, archiveTs + "#EXTINF:10.000,\n6.ts\n");
    await worker.text(MAIN);
    await worker.text(MAIN);
    expect(archiveReads(worker)).toBe(1);

    setSystemTime(T0 + ARCHIVE_READ_MS - 1);
    expect(await worker.text(MAIN)).toContain("#EXT-X-MEDIA-SEQUENCE:1008\n");
    expect(archiveReads(worker)).toBe(1);

    setSystemTime(T0 + ARCHIVE_READ_MS);
    const out = await worker.text(MAIN);
    expect(archiveReads(worker)).toBe(2);
    expect(out).toContain("#EXT-X-MEDIA-SEQUENCE:1009\n");
    expect(out.trim().endsWith(`${ARCHIVE_BASE}6.ts`)).toBe(true);
    expect(events(worker, "archiveUsed")).toHaveLength(1);
    expect(events(worker, "archiveRestart")).toHaveLength(1);
  });

  test("a clean backup goes before the archive: the archive is not read", async () => {
    // the backup's token asked at the load (F-22), so the first poll of the break has its master
    const worker = boot({ prewarmAtLoad: true });
    await load(worker);
    await settle(() => worker.player.currentStream().getStreamByStreamType(StreamType.FRONTPAGE).length === 1);
    worker.twitch.mediaPlaylist(FRONTPAGE, fixture("m3u8/backup-clean.m3u8"));
    worker.twitch.mediaPlaylist(MAIN, midroll);
    expect(await worker.text(MAIN)).toBe(fixture("m3u8/backup-clean.m3u8"));
    expect(archiveReads(worker)).toBe(0);
  });

  test("archiveFallback off: no archive request, the ad segments go out blank as before", async () => {
    const worker = boot({ archiveFallback: false });
    await worker.text(USHER);
    worker.twitch.mediaPlaylist(MAIN, midroll);
    const out = await worker.text(MAIN);
    expect(out).not.toContain(ARCHIVE_BASE);
    expect(out).toContain("adsquared/ad-2003.ts");
    expect(worker.twitch.callsOf("archive")).toEqual([]);
  });

  test("no archive being recorded (a past broadcast's, or none): only the lookup, asked again ARCHIVE_RETRY_MS later at a break", async () => {
    for (const kind of ["recorded", "none"] as const) {
      const worker = boot({}, kind);
      await worker.text(USHER);
      await settle(() => events(worker, "archiveFound").length === 1);
      expect(events(worker, "archiveFound")).toEqual([expect.objectContaining({ ok: false })]);
      worker.twitch.mediaPlaylist(MAIN, midroll);
      expect(await worker.text(MAIN)).not.toContain(ARCHIVE_BASE);
      expect(worker.twitch.callsOf("archive")).toHaveLength(1);

      setSystemTime(T0 + ARCHIVE_RETRY_MS);
      await worker.text(MAIN);
      await settle(() => worker.twitch.callsOf("archive").length === 2);
      expect(worker.twitch.callsOf("archive")).toHaveLength(2);
    }
  });

  test("an archive whose playlist is gone (404) is dropped and the poll goes on as without one", async () => {
    const worker = boot();
    await load(worker);
    worker.twitch.mediaPlaylist(ARCHIVE);
    (worker.twitch as any).media.delete(ARCHIVE);
    worker.twitch.mediaPlaylist(MAIN, midroll);
    const out = await worker.text(MAIN);
    expect(out).not.toContain(ARCHIVE_BASE);
    expect(worker.player.currentStream().archive).toBeNull();
  });

  test("archiveRestart off: no restart into the archive or out of it", async () => {
    const worker = boot({ archiveRestart: false });
    await load(worker);
    // the page's playlist after the break numbers the stream past the archive's numbers, as it does after a break
    const after = live.replace("#EXT-X-MEDIA-SEQUENCE:1000", "#EXT-X-MEDIA-SEQUENCE:1030");
    worker.twitch.mediaPlaylist(MAIN, live, midroll, after);
    await worker.text(MAIN);
    expect(await worker.text(MAIN)).toContain(`${ARCHIVE_BASE}5.ts`);
    expect(await worker.text(MAIN)).toBe(after);
    expect(events(worker, "archiveRestart")).toEqual([]);
    expect(worker.posted.filter((m) => m.type === "pause")).toEqual([]);
  });
});
