// F-60 (T-865): a backup session read without ads on one page is read again by the next page's worker (a reload)
// before any new token; a token asked at the new page's preroll is a new session with its own ad (B-068)
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { silenceConsole } from "../harness/console";
import { fixture } from "../harness/fixtures";
import { createWorkerScope } from "../harness/worker-scope";
import { FakeTwitch } from "../harness/fake-twitch";
import { StreamType } from "../../src/modules/stream/interface/stream.enum";
import { KEPT_MAX_AGE_MS } from "../../src/modules/stream/kept-sessions";

silenceConsole(["log", "warn", "error", "info", "debug"]);

const HOST = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/";
const USHER = "https://usher.ttvnw.net/api/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG";
const MAIN = `${HOST}chunked.m3u8`;
const T0 = Date.parse("2026-10-03T12:00:12.000Z");
const masterFor = (prefix: string) => fixture("m3u8/master-video-weaver.m3u8").replaceAll(HOST, HOST + prefix);
const preroll = fixture("m3u8/media-ssai-preroll.m3u8");
const clean = fixture("m3u8/backup-clean.m3u8");
const ads = fixture("m3u8/backup-ads.m3u8");
// a playlist that stopped moving: its newest segment 10 minutes before the page's
const stale = clean.replaceAll("2026-10-03T12:1", "2026-10-03T11:5");
const SETTINGS = { backupPlayerTypes: [StreamType.FRONTPAGE, StreamType.PICTURE], prewarmAtLoad: true, lowQualityFallback: false };

const events = (worker: ReturnType<typeof createWorkerScope>, type: string) => worker.posted.filter((m) => m.type === "purpleEvent" && m.event.type === type).map((m) => m.event);
const tokensFor = (twitch: FakeTwitch, type: string) => twitch.callsOf("gql").filter((c) => c.playerType === type).length;
const reported = (worker: ReturnType<typeof createWorkerScope>) => worker.posted.filter((m) => m.type === "backupSessions");

// the first page: its preroll served by picture-by-picture, whose session the worker tells the page
async function firstPage(settings: Record<string, unknown> = {}) {
  setSystemTime(T0);
  const twitch = new FakeTwitch();
  twitch.master("channel", masterFor(""));
  twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
  twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
  twitch.mediaPlaylist(`${HOST}frontpage-chunked.m3u8`, ads);
  twitch.mediaPlaylist(`${HOST}picture-chunked.m3u8`, clean);
  twitch.mediaPlaylist(MAIN, preroll);
  const worker = createWorkerScope(twitch);
  worker.send("setSettings", { whitelist: [], ...SETTINGS, ...settings });
  await worker.text(USHER);
  await Bun.sleep(5); // F-22's tokens at the load
  const given = await worker.text(MAIN);
  return { twitch, worker, given };
}

// the reloaded page: a new worker on the same Twitch, whose new picture-by-picture tokens give a session with its own ad
async function reloaded(twitch: FakeTwitch, store: unknown, settings: Record<string, unknown> = {}) {
  twitch.master("channel", masterFor("picture2-"), StreamType.PICTURE);
  twitch.mediaPlaylist(`${HOST}picture2-chunked.m3u8`, ads);
  const calls = twitch.calls.length;
  const worker = createWorkerScope(twitch);
  worker.send("setSettings", { whitelist: [], ...SETTINGS, ...settings });
  if (store !== undefined) worker.send("setKeptSessions", store);
  await worker.text(USHER);
  await Bun.sleep(5);
  const given = await worker.text(MAIN);
  await Bun.sleep(5);
  return { worker, given, newCalls: () => twitch.calls.slice(calls) };
}

const storeOf = (message: any) => ({ [message.channel]: { at: Date.now(), sessions: message.sessions } });
// the report with only picture-by-picture's session (the first page's frontpage session, read with ads, goes too)
const pictureOnly = (message: any) => ({ ...message, sessions: message.sessions.filter((s: any) => s.type === StreamType.PICTURE) });

afterEach(() => setSystemTime());

describe("F-60: backup sessions kept across a reload", () => {
  test("the first page tells the page, per type, the session read without ads, else the oldest, once", async () => {
    const { worker, given } = await firstPage();
    expect(given).toContain("backup-3007.ts");
    const messages = reported(worker);
    expect(messages).toHaveLength(1);
    expect(messages[0].channel).toBe("channel");
    // frontpage's oldest: F-22's token at the load, read with ads (the one F-09 asked after it is newer)
    expect(messages[0].sessions.map((s: any) => [s.type, s.variants[0].url, s.at])).toEqual([
      [StreamType.FRONTPAGE, `${HOST}frontpage-chunked.m3u8`, T0],
      [StreamType.PICTURE, `${HOST}picture-chunked.m3u8`, T0],
    ]);
    await worker.text(MAIN);
    expect(reported(worker)).toHaveLength(1); // nothing changed
  });

  test("keepBackupSessions (default on): the reloaded page reads the kept session first and serves it, with no picture-by-picture token", async () => {
    const first = await firstPage();
    setSystemTime(T0 + 30_000);
    const { worker, given, newCalls } = await reloaded(first.twitch, storeOf(pictureOnly(reported(first.worker)[0])));
    expect(events(worker, "keptSessions").map((e) => e.count)).toEqual([1]);
    expect(given).toContain("backup-3007.ts");
    expect(given).not.toContain("adsquared");
    const calls = newCalls();
    expect(calls.filter((c) => c.kind === "gql" && c.playerType === StreamType.PICTURE)).toEqual([]); // F-22 skipped it, and no poll asked
    expect(calls.filter((c) => c.kind === "gql" && c.playerType === StreamType.FRONTPAGE)).toHaveLength(2); // F-22's, and one after its ads (F-09)
    expect(calls.some((c) => c.url.startsWith(`${HOST}picture-chunked.m3u8`))).toBe(true);
    expect(calls.some((c) => c.url.startsWith(`${HOST}picture2-`))).toBe(false);
    expect(events(worker, "keptSessionRead").map(({ channel, playerType, kept }) => ({ channel, playerType, kept }))).toEqual([{ channel: "channel", playerType: StreamType.PICTURE, kept: "clean" }]);
    expect(events(worker, "backupUsed").map((e) => e.playerType)).toEqual([StreamType.PICTURE]);
    // and it is told on to the next page, with this read's time
    expect(reported(worker).map((m) => m.sessions[0].at)).toEqual([T0 + 30_000]);
  });

  test("without the kept session (2.8.1's behavior) the reloaded page's new picture-by-picture token has its own ad: blank segments", async () => {
    const first = await firstPage();
    setSystemTime(T0 + 30_000);
    const { given } = await reloaded(first.twitch, undefined);
    expect(given).not.toContain("backup-3007.ts");
  });

  test("keepBackupSessions off: no session is told or adopted", async () => {
    const first = await firstPage({ keepBackupSessions: false });
    expect(reported(first.worker)).toEqual([]);
    setSystemTime(T0 + 30_000);
    const store = { channel: { at: Date.now(), sessions: [{ type: StreamType.PICTURE, at: T0, variants: [{ quality: "1080p60 (source)", resolution: "1920x1080", codecs: "avc1.64002A,mp4a.40.2", bandwidth: 8534030, url: `${HOST}picture-chunked.m3u8` }] }] } };
    const { worker, given, newCalls } = await reloaded(first.twitch, store, { keepBackupSessions: false });
    expect(events(worker, "keptSessions")).toEqual([]);
    expect(newCalls().filter((c) => c.kind === "gql" && c.playerType === StreamType.PICTURE).length).toBeGreaterThan(0);
    expect(given).not.toContain("backup-3007.ts");
  });

  test("a kept session older than KEPT_MAX_AGE_MS is not adopted", async () => {
    const first = await firstPage();
    setSystemTime(T0 + KEPT_MAX_AGE_MS + 1000);
    const { worker } = await reloaded(first.twitch, storeOf(pictureOnly(reported(first.worker)[0])));
    expect(events(worker, "keptSessions")).toEqual([]);
  });

  test("a kept session whose playlist stopped moving is dropped at its first read, and its type gets a new token", async () => {
    const first = await firstPage();
    first.twitch.mediaPlaylist(`${HOST}picture-chunked.m3u8`, stale);
    setSystemTime(T0 + 30_000);
    const { worker, given, newCalls } = await reloaded(first.twitch, storeOf(pictureOnly(reported(first.worker)[0])));
    expect(events(worker, "keptSessionRead").map((e) => e.kept)).toEqual(["stale"]);
    expect(given).not.toContain("backup-3007.ts");
    expect(newCalls().filter((c) => c.kind === "gql" && c.playerType === StreamType.PICTURE)).toHaveLength(1);
    expect(worker.player.currentStream().getStreamByStreamType(StreamType.PICTURE).every((s) => !s.urlList.some((v) => v.url.includes("/picture-")))).toBe(true);
  });

  test("a kept session whose request fails is dropped, and its type gets a new token", async () => {
    const first = await firstPage();
    (first.twitch as any).media.delete(`${HOST}picture-chunked.m3u8`);
    setSystemTime(T0 + 30_000);
    const { worker, newCalls } = await reloaded(first.twitch, storeOf(pictureOnly(reported(first.worker)[0])));
    expect(events(worker, "keptSessionRead").map((e) => e.kept)).toEqual(["failed"]);
    expect(newCalls().filter((c) => c.kind === "gql" && c.playerType === StreamType.PICTURE)).toHaveLength(1);
  });

  test("a kept session with its own ad stays its type's first server (F-40) next to the new token", async () => {
    const first = await firstPage();
    first.twitch.mediaPlaylist(`${HOST}picture-chunked.m3u8`, ads);
    setSystemTime(T0 + 30_000);
    const { worker } = await reloaded(first.twitch, storeOf(pictureOnly(reported(first.worker)[0])));
    expect(events(worker, "keptSessionRead").map((e) => e.kept)).toEqual(["ads"]);
    await Bun.sleep(5);
    const pictures = worker.player.currentStream().getStreamByStreamType(StreamType.PICTURE);
    expect(pictures[0].urlList.some((v) => v.url === `${HOST}picture-chunked.m3u8`)).toBe(true);
    expect(pictures).toHaveLength(2);
  });

  test("a store that arrives after the channel's usher request is adopted then", async () => {
    const first = await firstPage();
    setSystemTime(T0 + 30_000);
    first.twitch.master("channel", masterFor("picture2-"), StreamType.PICTURE);
    first.twitch.mediaPlaylist(`${HOST}picture2-chunked.m3u8`, ads);
    const worker = createWorkerScope(first.twitch);
    worker.send("setSettings", { whitelist: [], ...SETTINGS, prewarmAtLoad: false });
    await worker.text(USHER);
    worker.send("setKeptSessions", storeOf(pictureOnly(reported(first.worker)[0])));
    expect(events(worker, "keptSessions").map((e) => e.count)).toEqual([1]);
    expect(await worker.text(MAIN)).toContain("backup-3007.ts");
  });

  // level 3, 2026-12-09: the extension's storage answered 60 ms after the usher request; F-22's master for the type came
  // after the kept session was adopted and replaced it, so the kept session was never read
  test("a store that arrives after the usher request, before F-22's masters: the kept session stays and is read first", async () => {
    const first = await firstPage();
    setSystemTime(T0 + 30_000);
    first.twitch.master("channel", masterFor("picture2-"), StreamType.PICTURE);
    first.twitch.mediaPlaylist(`${HOST}picture2-chunked.m3u8`, ads);
    const worker = createWorkerScope(first.twitch);
    worker.send("setSettings", { whitelist: [], ...SETTINGS });
    await worker.text(USHER); // F-22's tokens asked
    worker.send("setKeptSessions", storeOf(pictureOnly(reported(first.worker)[0])));
    await Bun.sleep(5); // F-22's masters come
    expect(events(worker, "keptSessions").map((e) => e.count)).toEqual([1]);
    expect(await worker.text(MAIN)).toContain("backup-3007.ts");
    expect(events(worker, "keptSessionRead").map((e) => [e.playerType, e.kept])).toEqual([[StreamType.PICTURE, "clean"]]);
    expect(events(worker, "backupUsed").map((e) => e.playerType)).toEqual([StreamType.PICTURE]);
  });

  test("the store of another channel is not adopted", async () => {
    const first = await firstPage();
    setSystemTime(T0 + 30_000);
    const message = reported(first.worker)[0];
    const { worker } = await reloaded(first.twitch, { otherchannel: { at: Date.now(), sessions: message.sessions } });
    expect(events(worker, "keptSessions")).toEqual([]);
  });

  // logged out a token asked at a load with no break is clean most of the time (299 of 374, B-068) and is read only in a
  // break: one never read is kept too
  test("sessions never read, asked at a load with no break, are kept; the reloaded page's preroll is served by them", async () => {
    setSystemTime(T0);
    const twitch = new FakeTwitch();
    twitch.master("channel", masterFor(""));
    twitch.master("channel", masterFor("frontpage-"), StreamType.FRONTPAGE);
    twitch.master("channel", masterFor("picture-"), StreamType.PICTURE);
    twitch.mediaPlaylist(`${HOST}frontpage-chunked.m3u8`, clean);
    twitch.mediaPlaylist(`${HOST}picture-chunked.m3u8`, clean);
    twitch.mediaPlaylist(MAIN, fixture("m3u8/media-live-ts.m3u8"));
    const first = createWorkerScope(twitch);
    first.send("setSettings", { whitelist: [], ...SETTINGS });
    await first.text(USHER);
    await Bun.sleep(5);
    await first.text(MAIN);
    const told = reported(first);
    expect(told).toHaveLength(1);
    expect(told[0].sessions.map((s: any) => [s.type, s.at])).toEqual([[StreamType.FRONTPAGE, T0], [StreamType.PICTURE, T0]]);
    expect(twitch.callsOf("media").filter((c) => c.url.includes("frontpage-") || c.url.includes("picture-"))).toEqual([]); // never read

    setSystemTime(T0 + 30_000);
    twitch.master("channel", masterFor("frontpage2-"), StreamType.FRONTPAGE);
    twitch.mediaPlaylist(`${HOST}frontpage2-chunked.m3u8`, ads);
    twitch.mediaPlaylist(MAIN, preroll);
    const { worker, given, newCalls } = await reloaded(twitch, storeOf(told[0]));
    expect(events(worker, "keptSessions").map((e) => e.count)).toEqual([2]);
    expect(given).toContain("backup-3007.ts");
    expect(newCalls().filter((c) => c.kind === "gql")).toEqual([]); // F-22 skipped both types, the poll asked none
    expect(events(worker, "backupUsed").map((e) => e.playerType)).toEqual([StreamType.FRONTPAGE]);
  });

  // B-071: a session's own ad ends 30 to 120 s after its first read; a new token asked inside the page's break has its own
  test("a kept session read with ads at one reload, its ad over at the next, serves it while every new token has the ad", async () => {
    const first = await firstPage(); // frontpage's session read with ads, kept as its type's oldest
    first.twitch.mediaPlaylist(`${HOST}frontpage-chunked.m3u8`, clean); // its ad over
    first.twitch.mediaPlaylist(`${HOST}picture-chunked.m3u8`, ads);
    first.twitch.master("channel", masterFor("frontpage2-"), StreamType.FRONTPAGE);
    first.twitch.mediaPlaylist(`${HOST}frontpage2-chunked.m3u8`, ads);
    setSystemTime(T0 + 30_000);
    const { worker, given, newCalls } = await reloaded(first.twitch, storeOf(reported(first.worker)[0]));
    expect(events(worker, "keptSessions").map((e) => e.count)).toEqual([2]);
    expect(given).toContain("backup-3007.ts");
    expect(events(worker, "backupUsed").map((e) => e.playerType)).toEqual([StreamType.FRONTPAGE]);
    expect(newCalls().some((c) => c.url.startsWith(`${HOST}frontpage2-`))).toBe(false);
  });
});
