// T-864: the midroll of /channel-br (B-069) with every backup type answering ads. The page's playlist, poll by poll:
// the announcement over live segments, the ad segments entering the window, MEDIA-SEQUENCE held at the first ad segment
// while the playlist grows to 85 of them, the same playlist for 56 s (the held block, B-066), then the live window
// numbered past the break by the time held. A viewer's 2.8.1 log on that channel had breaks of 8 to 16 minutes; in the
// worker the break ends at the release, the first poll without ad segments.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { silenceConsole } from "../harness/console";
import { fixture } from "../harness/fixtures";
import { createWorkerScope, type WorkerHarness } from "../harness/worker-scope";
import { StreamType } from "../../src/modules/stream/interface/stream.enum";

silenceConsole();

const HOST = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/";
const USHER = "https://usher.ttvnw.net/api/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG";
const MAIN = `${HOST}chunked.m3u8`;
const EDGE = "https://video-edge.example/v1/segment/";
const T0 = Date.parse("2026-12-08T22:33:00.000Z");
const SEG = 2000;
const WINDOW = 15;
// global segment numbers: the pod's first and last ad segments, the jump at the release (B-069: 97)
const POD_FIRST = 1020;
const POD_SEGMENTS = 85;
const POD_LAST = POD_FIRST + POD_SEGMENTS - 1;
const JUMP = 97;

const iso = (n: number) => new Date(T0 + n * SEG).toISOString();
const isAd = (n: number) => n >= POD_FIRST && n <= POD_LAST;
const uri = (n: number) => (isAd(n) ? `${EDGE}ad/${n}.ts` : `${EDGE}live/${n}.ts`);

function playlist(seq: number, last: number, { announced = false } = {}) {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${seq}`];
  if (!isAd(seq)) lines.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${seq}`);
  const pod = announced || (seq <= POD_LAST && last >= POD_FIRST);
  if (pod) {
    lines.push(
      `#EXT-X-DATERANGE:ID="stitched-ad-${POD_FIRST}-${POD_SEGMENTS}",CLASS="twitch-stitched-ad",START-DATE="${iso(POD_FIRST)}",DURATION=${POD_SEGMENTS * 2}.000,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"`,
      `#EXT-X-DATERANGE:ID="source-${POD_FIRST}",CLASS="twitch-stream-source",START-DATE="${iso(POD_FIRST)}",DURATION=${POD_SEGMENTS * 2}.000,X-TV-TWITCH-STREAM-SOURCE="Amazon|AD_ID"`,
    );
  }
  for (let n = seq; n <= last; n++) {
    if (n > seq && isAd(n) !== isAd(n - 1)) lines.push("#EXT-X-DISCONTINUITY");
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(n)}`, `#EXTINF:2.000,${isAd(n) ? "Amazon|AD_ID" : "live"}`, uri(n));
  }
  if (!isAd(last) && !announced) lines.push(`#EXT-X-TWITCH-PREFETCH:${uri(last + 1)}`);
  return lines.join("\n") + "\n";
}

// one poll every 2 s from the stream clock's newest segment `clock`, as Twitch gave them on /channel-br
function polls() {
  const out: { clock: number; text: string; phase: string }[] = [];
  const at = (clock: number, text: string, phase: string) => out.push({ clock, text, phase });
  for (let clock = 1010; clock < POD_FIRST - 1; clock++) at(clock, playlist(clock - WINDOW + 1, clock), "live");
  at(POD_FIRST - 1, playlist(POD_FIRST - WINDOW, POD_FIRST - 1, { announced: true }), "announced");
  // the ad segments enter at the end of the window until it lists only them
  for (let clock = POD_FIRST; clock < POD_FIRST + WINDOW - 1; clock++) at(clock, playlist(clock - WINDOW + 1, clock), "entering");
  // MEDIA-SEQUENCE held at the first ad segment, one ad segment more a poll
  for (let clock = POD_FIRST + WINDOW - 1; clock <= POD_LAST; clock++) at(clock, playlist(POD_FIRST, clock), "growing");
  // the same playlist for 56 s
  for (let clock = POD_LAST + 1; clock <= POD_LAST + 28; clock++) at(clock, playlist(POD_FIRST, POD_LAST), "held");
  // the live window, its first number JUMP past the held one
  for (let clock = POD_FIRST + JUMP + WINDOW - 1; clock < POD_FIRST + JUMP + WINDOW + 4; clock++) at(clock, playlist(clock - WINDOW + 1, clock), "released");
  return out;
}

describe("the midroll of /channel-br with no clean backup (T-864, B-069)", () => {
  afterEach(() => setSystemTime());

  const run = async () => {
    setSystemTime(new Date(T0 + 1000 * SEG));
    const worker = createWorkerScope(undefined, { productDefaults: true });
    const preroll = fixture("m3u8/media-ssai-preroll.m3u8");
    const types = [StreamType.FRONTPAGE, StreamType.PICTURE];
    worker.twitch.master("channel", fixture("m3u8/master-video-weaver.m3u8"));
    for (const type of types) {
      worker.twitch.master("channel", fixture("m3u8/master-video-weaver.m3u8").replaceAll(HOST, `${HOST}${type}-`), type);
      worker.twitch.mediaPlaylist(`${HOST}${type}-chunked.m3u8`, preroll.replaceAll("/adsquared/ad-", `/adsquared/${type}-`));
    }
    worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", debug: true, backupPlayerTypes: types, androidBackups: false });
    await worker.text(USHER);
    const fetched = new Set<string>();
    const given: { phase: string; text: string; page: string; blocking: boolean | undefined; blankFetched: number }[] = [];
    let seen = 0;
    for (const poll of polls()) {
      setSystemTime(new Date(T0 + poll.clock * SEG + 500));
      worker.twitch.mediaPlaylist(MAIN, poll.text);
      const text = await worker.text(MAIN);
      // the player fetches the segments it has not fetched yet
      let blankFetched = 0;
      for (const line of text.split("\n")) {
        if (!line || line.startsWith("#") || fetched.has(line)) continue;
        fetched.add(line);
        if ((await (await worker.fetch(line)).arrayBuffer()).byteLength === 1137) blankFetched++;
      }
      await Bun.sleep(1);
      const states = worker.posted.slice(seen).filter((m: any) => m.type === "adState");
      seen = worker.posted.length;
      given.push({ phase: poll.phase, text, page: poll.text, blocking: states.length ? (states.at(-1) as any).blocking : undefined, blankFetched });
    }
    return { worker, given };
  };
  const events = (worker: WorkerHarness, type: string) => worker.posted.filter((m: any) => m.type === "purpleEvent" && m.event.type === type).map((m: any) => m.event);

  test("blank segments for every ad segment, none asked from Twitch; the break from the announcement to the release", async () => {
    const { worker, given } = await run();
    const adAsked = worker.twitch.calls.filter((c) => c.url.startsWith(`${EDGE}ad/`));
    expect(adAsked).toEqual([]);
    expect(given.filter((g) => g.phase !== "released").reduce((sum, g) => sum + g.blankFetched, 0)).toBe(POD_SEGMENTS);
    // adState is posted at each change only: on at the announcement, off at the release
    const changes = given.flatMap((g, i) => (g.blocking === undefined ? [] : [{ i, phase: g.phase, blocking: g.blocking }]));
    expect(changes.map(({ phase, blocking }) => [phase, blocking])).toEqual([
      ["announced", true],
      ["released", false],
    ]);
    expect(changes[1].i).toBe(given.findIndex((g) => g.phase === "released"));
  });

  test("the release: the page's playlist untouched, one restart after the blank segments (F-37) with their count", async () => {
    const { worker, given } = await run();
    const released = given.filter((g) => g.phase === "released");
    for (const g of released) expect(g.text).toBe(g.page);
    expect(events(worker, "blankRestart").map((e) => e.count)).toEqual([POD_SEGMENTS]);
  });
});
