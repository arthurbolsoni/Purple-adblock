// F-62 (T-869): the archive's playlist as the player gets it through a break (archive.ts)
import { describe, expect, test } from "bun:test";
import { fixture } from "../../../harness/fixtures";
import { archiveWindow } from "../../../../src/modules/player/archive";

const URL_TS = "https://vod.example.cloudfront.net/ARCHIVE_PATH/720p60/index-dvr.m3u8";
const BASE = "https://vod.example.cloudfront.net/ARCHIVE_PATH/720p60/";
const ts = fixture("m3u8/archive-ts.m3u8");
const fmp4 = fixture("m3u8/archive-fmp4.m3u8");
// the archive's playlist one segment later
const grown = ts.replace("#EXT-X-TWITCH-TOTAL-SECS:60.000", "#EXT-X-TWITCH-TOTAL-SECS:70.000") + "#EXTINF:10.000,\n6.ts\n";

describe("archiveWindow", () => {
  test("its newest segments, the first numbered `next`, with absolute URIs, no playlist type, the window's elapsed time and every other header line", () => {
    const window = archiveWindow(ts, URL_TS, null, 2008)!;
    expect(window.text).toBe(
      [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        "#EXT-X-TARGETDURATION:10",
        "#ID3-EQUIV-TDTG:2026-10-03T12:10:14",
        "#EXT-X-MEDIA-SEQUENCE:2008",
        "#EXT-X-TWITCH-ELAPSED-SECS:40.000",
        "#EXT-X-TWITCH-TOTAL-SECS:60.000",
        "#EXTINF:10.000,",
        `${BASE}4.ts`,
        "#EXTINF:10.000,",
        `${BASE}5.ts`,
        "",
      ].join("\n"),
    );
    // segment 0 gets 2004: the next read numbers the archive's segments alike
    expect(window.base).toBe(2004);
    expect(window.newest).toBe(2009);
  });

  test("the next read keeps the numbers: a new segment gets the number after the last one", () => {
    const window = archiveWindow(grown, URL_TS, 2004, 0, 2009)!;
    expect(window.text).toContain("#EXT-X-MEDIA-SEQUENCE:2009\n");
    expect(window.text.endsWith(`${BASE}5.ts\n#EXTINF:10.000,\n${BASE}6.ts\n`)).toBe(true);
    expect(window.newest).toBe(2010);
  });

  test("a player behind the window gets the segments past its newest number", () => {
    const window = archiveWindow(grown, URL_TS, 2004, 0, 2007)!;
    expect(window.text).toContain("#EXT-X-MEDIA-SEQUENCE:2008\n");
    expect(window.text.match(/\.ts$/gm)).toHaveLength(3);
  });

  test("fMP4: the window's EXT-X-MAP before its first segment, absolute; date-times kept", () => {
    const text = archiveWindow(fmp4, URL_TS, null, 10)!.text;
    const lines = text.split("\n");
    expect(lines.filter((line) => line.startsWith("#EXT-X-MAP"))).toEqual([`#EXT-X-MAP:URI="${BASE}init-0.mp4"`]);
    expect(lines.indexOf(`#EXT-X-MAP:URI="${BASE}init-0.mp4"`)).toBeLessThan(lines.indexOf("#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:09:40.000Z"));
    expect(text).toContain(`#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:09:50.000Z\n#EXTINF:10.000,\n${BASE}5.mp4\n`);
    expect(text).toContain("#EXT-X-VERSION:6\n");
  });

  test("a second EXT-X-MAP inside the window comes before the segment it applies to", () => {
    const changed = fmp4.replace("#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:09:50.000Z", '#EXT-X-MAP:URI="init-1.mp4"\n#EXT-X-PROGRAM-DATE-TIME:2026-10-03T12:09:50.000Z');
    const lines = archiveWindow(changed, URL_TS, null, 10)!.text.split("\n");
    expect(lines.filter((line) => line.startsWith("#EXT-X-MAP"))).toEqual([`#EXT-X-MAP:URI="${BASE}init-0.mp4"`, `#EXT-X-MAP:URI="${BASE}init-1.mp4"`]);
    expect(lines.indexOf(`#EXT-X-MAP:URI="${BASE}init-1.mp4"`)).toBe(lines.indexOf(`${BASE}4.mp4`) + 1);
  });

  test("EXT-X-ENDLIST goes (an archive the broadcast ended); a playlist without a segment gives nothing", () => {
    expect(archiveWindow(ts + "#EXT-X-ENDLIST\n", URL_TS, null, 0)!.text).not.toContain("#EXT-X-ENDLIST");
    expect(archiveWindow("#EXTM3U\n#EXT-X-TARGETDURATION:10\n", URL_TS, null, 0)).toBeNull();
  });

  test("without EXT-X-MEDIA-SEQUENCE in the archive's header, one is added after #EXTM3U", () => {
    const text = archiveWindow(ts.replace("#EXT-X-MEDIA-SEQUENCE:0\n", ""), URL_TS, null, 7)!.text;
    expect(text.startsWith("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n")).toBe(true);
  });
});
