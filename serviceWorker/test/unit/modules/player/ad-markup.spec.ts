// F-49, F-50 (T-853): the client-side ad slot's DATERANGE out of the playlist given to the player, the ad's URLs and
// verifications emptied (the reference script's removeClientSideAdSlotMarkers, TwitchAdUrlRewriteRegex, ADVERIFICATIONS).
import { describe, expect, test } from "bun:test";
import { AD_URL_TARGET, EMPTY_VERIFICATIONS, scrubAdMarkup } from "../../../../src/modules/player/ad-markup";
import { Player } from "../../../../src/modules/player/player";
import { fixture } from "../../../harness/fixtures";

const ON = { slots: true, urls: true };
const MARKED = fixture("m3u8/media-marked-live.m3u8");
const MIDROLL = fixture("m3u8/media-ssai-midroll.m3u8");
const STITCHED =
  '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-10-03T12:10:06.000Z",DURATION=6.000,X-TV-TWITCH-AD-URL="https://ads.example/click?id=1",X-TV-TWITCH-AD-CLICK-TRACKING-URLS="https://t.example/a,https://t.example/b",X-TV-TWITCH-AD-ADVERIFICATIONS="eyJWZXJpZmljYXRpb24iOlt7InZlbmRvciI6IngifV19",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"';
const media = (daterange: string) => `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:10
${daterange}
#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:10:06.000Z
#EXTINF:2.000,live
https://seg.example/live-10.ts
`;

describe("scrubAdMarkup", () => {
  test("F-49: the twitch-maf-ad DATERANGE goes, every other line stays as it was", () => {
    const out = scrubAdMarkup(MARKED, ON);
    const removed = MARKED.split("\n").filter((line) => !out.split("\n").includes(line));
    expect(removed).toHaveLength(1);
    expect(removed[0]).toStartWith("#EXT-X-DATERANGE:");
    expect(removed[0]).toContain('CLASS="twitch-maf-ad"');
    expect(out.split("\n").filter((line) => !MARKED.includes(line))).toEqual([]);
  });

  test("F-50: the ad's URLs become https://twitch.tv, its verifications an empty list; nothing else on the line changes", () => {
    const out = scrubAdMarkup(media(STITCHED), ON);
    const line = out.split("\n")[4];
    expect(line).toContain(`X-TV-TWITCH-AD-URL="${AD_URL_TARGET}"`);
    expect(line).toContain(`X-TV-TWITCH-AD-CLICK-TRACKING-URLS="${AD_URL_TARGET}"`);
    expect(line).toContain(`X-TV-TWITCH-AD-ADVERIFICATIONS="${EMPTY_VERIFICATIONS}"`);
    expect(JSON.parse(atob(EMPTY_VERIFICATIONS))).toEqual({ Verification: [] });
    expect(line).toContain('X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"');
    expect(line.replace(/"[^"]*"/g, '""')).toBe(STITCHED.replace(/"[^"]*"/g, '""'));
    expect(out.split("\n").length).toBe(media(STITCHED).split("\n").length);
  });

  test("each setting alone", () => {
    expect(scrubAdMarkup(MARKED, { slots: false, urls: true })).toBe(MARKED);
    expect(scrubAdMarkup(media(STITCHED), { slots: true, urls: false })).toBe(media(STITCHED));
    expect(scrubAdMarkup(media(STITCHED), { slots: false, urls: false })).toBe(media(STITCHED));
  });

  test("the same text: a playlist without those lines, a master playlist, an ad URL outside a DATERANGE", () => {
    const live = fixture("m3u8/media-live-ts.m3u8");
    expect(scrubAdMarkup(live, ON)).toBe(live);
    const master = `#EXTM3U\n${STITCHED.replace("stitched-ad-1", "session")}\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://x.example/a.m3u8\n`;
    expect(scrubAdMarkup(master, ON)).toBe(master);
    const comment = media("#X-TV-TWITCH-AD-URL=\"https://ads.example/\"");
    expect(scrubAdMarkup(comment, ON)).toBe(comment);
  });

  test("the midroll fixture keeps its segments and tags (rule 3)", () => {
    const out = scrubAdMarkup(MIDROLL, ON);
    expect(out.split("\n").length).toBe(MIDROLL.split("\n").length);
    expect(out.split("\n").filter((line) => !line.startsWith("#EXT-X-DATERANGE:"))).toEqual(MIDROLL.split("\n").filter((line) => !line.startsWith("#EXT-X-DATERANGE:")));
  });
});

describe("Player: the playlist given to the player", () => {
  const makeContext = () => ({ logger: () => {}, postMessage: () => {}, request: async () => new Response("") });

  test("a whitelisted channel's playlist and one before the usher come as Twitch sent them", async () => {
    const before = new Player(makeContext() as any);
    expect(await before.onFetch(MARKED)).toBe(MARKED);

    const whitelisted = new Player(makeContext() as any);
    whitelisted.setSettings({ whitelist: ["channel"], toggleProxy: false, proxyUrl: "" });
    whitelisted.setChannel("channel");
    expect(await whitelisted.onFetch(MARKED)).toBe(MARKED);

    const player = new Player(makeContext() as any);
    player.setChannel("channel");
    expect(await player.onFetch(MARKED)).toBe(scrubAdMarkup(MARKED, ON));
  });
});
