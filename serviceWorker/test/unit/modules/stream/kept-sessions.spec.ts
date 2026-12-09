// F-60 (T-865): the backup sessions kept across a page reload, the worker's side
import { describe, expect, test } from "bun:test";
import { Server, StreamUrl } from "../../../../src/modules/stream/interface/stream.types";
import {
  KEPT_MAX_AGE_MS,
  KEPT_MAX_CHANNELS,
  KEPT_MAX_SESSIONS,
  KEPT_MAX_VARIANTS,
  KEPT_REFRESH_MS,
  KEPT_STALE_MS,
  KeptSessions,
  fromServer,
  isPlaylistUrl,
  newestDate,
  sanitizeSessions,
  sanitizeStore,
  toServer,
} from "../../../../src/modules/stream/kept-sessions";

const NOW = Date.parse("2026-12-09T03:00:00.000Z");
const URL_480 = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/picture-480.m3u8";
const URL_360 = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/picture-360.m3u8";
const variant = (url: string, quality = "480p") => ({ quality, resolution: "852x480", codecs: "avc1.4D401F,mp4a.40.2", bandwidth: 1427999, url });
const session = (type: string, at = NOW, urls = [URL_480]) => ({ type, variants: urls.map((url) => variant(url)), at });
const server = (type: string, urls = [URL_480]) => new Server({ type, urlList: urls.map((url) => new StreamUrl(variant(url))), sig: true });
const playlist = (newest: string) => `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-PROGRAM-DATE-TIME:2026-12-09T02:59:58.000Z\n#EXTINF:2.000,live\nhttps://x.hls.ttvnw.net/a.ts\n#EXT-X-PROGRAM-DATE-TIME:${newest}\n#EXTINF:2.000,live\nhttps://x.hls.ttvnw.net/b.ts\n`;

describe("kept sessions: what is kept", () => {
  test("only https playlist URLs on Twitch's video hosts", () => {
    expect(isPlaylistUrl(URL_480)).toBe(true);
    expect(isPlaylistUrl("http://video-weaver.example.hls.ttvnw.net/v1/playlist/a.m3u8")).toBe(false);
    expect(isPlaylistUrl("https://evil.example/v1/playlist/a.m3u8")).toBe(false);
    expect(isPlaylistUrl("https://ttvnw.net.evil.example/a.m3u8")).toBe(false);
    expect(isPlaylistUrl("https://video-weaver.example.hls.ttvnw.net/v1/segment/a.ts")).toBe(false);
    expect(isPlaylistUrl(`https://a.ttvnw.net/${"x".repeat(4000)}.m3u8`)).toBe(false);
    expect(isPlaylistUrl(42)).toBe(false);
  });

  test("sessions keep their fields, drop what is not expected, and leave out the old, the future and the oversized", () => {
    const extra = { ...session("picture-by-picture"), token: "SECRET", variants: [{ ...variant(URL_480), sig: "SIG", bandwidth: -1 }, { url: "https://evil.example/a.m3u8" }] };
    expect(sanitizeSessions([extra], NOW)).toEqual([{ type: "picture-by-picture", at: NOW, variants: [{ ...variant(URL_480), bandwidth: 0 }] }]);
    expect(sanitizeSessions([session("site", NOW - KEPT_MAX_AGE_MS - 1)], NOW)).toEqual([]);
    expect(sanitizeSessions([session("site", NOW + 120_000)], NOW)).toEqual([]);
    expect(sanitizeSessions([session("Site <script>")], NOW)).toEqual([]);
    expect(sanitizeSessions([session("site@android"), session("autoplay~anon"), session("channel_home_live")], NOW).map((s) => s.type)).toEqual(["site@android", "autoplay~anon", "channel_home_live"]);
    expect(sanitizeSessions(Array.from({ length: 20 }, () => session("site")), NOW)).toHaveLength(KEPT_MAX_SESSIONS);
    const many = Array.from({ length: 20 }, (_, i) => `https://a.hls.ttvnw.net/v1/playlist/${i}.m3u8`);
    expect(sanitizeSessions([session("site", NOW, many)], NOW)[0].variants).toHaveLength(KEPT_MAX_VARIANTS);
    expect(sanitizeSessions("nope", NOW)).toEqual([]);
  });

  test("a store keeps the newest channels with sessions left, under Twitch's login rule", () => {
    const store: Record<string, unknown> = { "Bad Channel": { at: NOW, sessions: [session("site")] }, empty: { at: NOW, sessions: [] } };
    for (let i = 0; i < 12; i++) store[`channel${i}`] = { at: NOW - i * 1000, sessions: [session("site")] };
    const kept = sanitizeStore(store, NOW);
    expect(Object.keys(kept)).toEqual(Array.from({ length: KEPT_MAX_CHANNELS }, (_, i) => `channel${i}`));
    expect(sanitizeStore([], NOW)).toEqual({});
    expect(sanitizeStore(null, NOW)).toEqual({});
  });

  test("a server and a session convert both ways", () => {
    const s = server("popout", [URL_480, URL_360]);
    const kept = fromServer(s, NOW);
    expect(kept).toEqual({ type: "popout", at: NOW, variants: [variant(URL_480), variant(URL_360)] });
    const back = toServer(kept);
    expect(back.type).toBe("popout");
    expect(back.urlList.map((v) => v.url)).toEqual([URL_480, URL_360]);
    expect(back.bestQuality()?.url).toBe(URL_480);
  });

  test("newestDate is the newest PROGRAM-DATE-TIME", () => {
    expect(newestDate(playlist("2026-12-09T03:00:00.000Z"))).toBe(NOW);
    expect(newestDate("#EXTM3U\n")).toBeNull();
  });
});

describe("KeptSessions", () => {
  const stream = (list: Server[] = []) => ({ list, add: (s: Server) => list.unshift(s) });

  test("adopt adds the channel's sessions once, each first, skipping a URL the stream has", () => {
    const kept = new KeptSessions();
    const existing = server("site", [URL_360]);
    const target = stream([existing]);
    expect(kept.adopt("channel", target, NOW)).toBe(0); // no store yet: not counted as adopted
    kept.setStore({ channel: { at: NOW, sessions: [session("picture-by-picture"), session("site", NOW, [URL_360])] }, other: { at: NOW, sessions: [session("popout")] } }, NOW);
    expect(kept.adopt("channel", target, NOW)).toBe(1);
    expect(target.list.map((s) => s.type)).toEqual(["picture-by-picture", "site"]);
    expect(kept.isKept(target.list[0])).toBe(true);
    expect(kept.isKept(existing)).toBe(false);
    expect(kept.adopt("channel", target, NOW)).toBe(0);
    expect(target.list).toHaveLength(2);
  });

  test("adopt leaves out sessions older than KEPT_MAX_AGE_MS at the time of the load", () => {
    const kept = new KeptSessions();
    kept.setStore({ channel: { at: NOW, sessions: [session("site", NOW - KEPT_MAX_AGE_MS + 1000)] } }, NOW);
    expect(kept.adopt("channel", stream(), NOW + 2000)).toBe(0);
  });

  test("a kept server's first read only: stale when its newest segment is KEPT_STALE_MS behind the page's; failed without a playlist", () => {
    const kept = new KeptSessions();
    kept.setStore({ channel: { at: NOW, sessions: [session("site"), session("popout"), session("embed")] } }, NOW);
    const target = stream();
    kept.adopt("channel", target, NOW);
    const [site, popout, embed] = target.list;
    expect([site, popout, embed].map((s) => s.type)).toEqual(["site", "popout", "embed"]);
    expect(kept.firstRead(site, playlist("2026-12-09T03:00:00.000Z"), NOW + KEPT_STALE_MS - 1)).toBe("fresh");
    expect(kept.firstRead(site, playlist("2026-12-09T03:00:00.000Z"), NOW + KEPT_STALE_MS * 10)).toBeNull(); // read before
    expect(kept.firstRead(popout, playlist("2026-12-09T03:00:00.000Z"), NOW + KEPT_STALE_MS)).toBe("stale");
    expect(kept.firstRead(embed, null, NOW)).toBe("failed");
    expect(kept.firstRead(server("site"), playlist("2026-12-09T03:00:00.000Z"), NOW)).toBeNull(); // not kept
  });

  const made = (type: string, at: number, urls = [URL_480]) => Object.assign(server(type, urls), { createdAt: at });

  test("report: per type the session read without ads last, else the oldest, in the chain's order, when they change or after KEPT_REFRESH_MS", () => {
    const kept = new KeptSessions();
    const picture = made("picture-by-picture", NOW);
    const popout = made("popout", NOW, [URL_360]);
    const list = [picture, popout];
    const order = ["popout", "picture-by-picture"];
    // none read without ads: each type's oldest, with its master's time
    expect(kept.report("channel", list, order, NOW + 1)).toEqual({ channel: "channel", sessions: [fromServer(popout, NOW), fromServer(picture, NOW)] });
    expect(kept.report("channel", list, order, NOW + 2)).toBeNull();
    kept.readNotClean("popout", popout); // read with ads: still the type's oldest
    expect(kept.report("channel", list, order, NOW + 3)).toBeNull();
    kept.readClean("picture-by-picture", picture, NOW + 4); // read without ads: told with that read's time
    expect(kept.report("channel", list, order, NOW + 5)).toBeNull(); // the same sessions
    expect(kept.report("channel", list, order, NOW + 2 + KEPT_REFRESH_MS)).toEqual({ channel: "channel", sessions: [fromServer(popout, NOW), fromServer(picture, NOW + 4)] });
    list.splice(0, 2); // both dropped from the stream
    expect(kept.report("channel", list, order, NOW + 3 + KEPT_REFRESH_MS)).toEqual({ channel: "channel", sessions: [] });
    expect(kept.report("channel", list, order, NOW + 10 * KEPT_REFRESH_MS)).toBeNull(); // an empty list once
  });

  test("with no read without ads a type's oldest server goes, KEPT_MAX_AGE_MS old at most; one read without ads goes before an older one", () => {
    const kept = new KeptSessions();
    const order = ["site", "embed"];
    const old = made("site", NOW - KEPT_MAX_AGE_MS - 1);
    const older = made("site", NOW - 60_000);
    const newer = made("site", NOW - 1000, [URL_360]);
    expect(kept.report("channel", [old, newer, older], order, NOW)?.sessions).toEqual([fromServer(older, NOW - 60_000)]);
    const embedOld = made("embed", NOW - 30_000);
    const embedNew = made("embed", NOW - 5000, [URL_360]);
    kept.readClean("embed", embedNew, NOW - 2000);
    expect(kept.report("channel", [old, newer, older, embedOld, embedNew], order, NOW)?.sessions).toEqual([fromServer(older, NOW - 60_000), fromServer(embedNew, NOW - 2000)]);
    kept.readNotClean("embed", embedNew); // read with ads since: the oldest again
    expect(kept.report("channel", [old, newer, older, embedOld, embedNew], order, NOW)?.sessions).toEqual([fromServer(older, NOW - 60_000), fromServer(embedOld, NOW - 30_000)]);
  });

  test("readNotClean of another server of the type keeps the clean one; another channel starts with no read", () => {
    const kept = new KeptSessions();
    const a = made("site", NOW - 1000);
    const b = made("site", NOW - 5000, [URL_360]);
    kept.readClean("site", a, NOW);
    kept.readNotClean("site", b);
    expect(kept.report("channel", [a, b], ["site"], NOW)?.sessions).toEqual([fromServer(a, NOW)]);
    kept.channelChanged();
    expect(kept.report("other", [a, b], ["site"], NOW)?.sessions).toEqual([fromServer(b, NOW - 5000)]); // the oldest
  });
});
