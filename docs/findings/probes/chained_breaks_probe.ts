// Breaks that follow each other with no playlist without ads between them (T-879, 2026-12-26).
//
//   bun docs/findings/probes/chained_breaks_probe.ts
//
// Player polls a page playlist whose stitched breaks come before Twitch drops the block of the one before (B-066: the
// block stays 14 to 38 s after the ads; B-039: a preroll that goes on into a midroll). Each break has one ad segment
// more than the live segments it covers, so the page numbers the stream one further ahead after it (B-054). A clean
// backup numbers the stream by its live numbers. Printed per poll: the numbers the player gets against the live ones,
// and what a player that goes on with the first number listed past its last one misses or gets again (with a playlist
// that starts further ahead, twitch.tv's player did so, 2026-12-26). Before T-879's fix: a live segment skipped in the
// third break, segments again without a restart at its end and the fourth's.
import { Player } from "../../../serviceWorker/src/modules/player/player";
import { StreamType } from "../../../serviceWorker/src/modules/stream/interface/stream.enum";

const T0 = Date.parse("2026-12-26T00:00:00.000Z");
const MAIN = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/main.m3u8";
const BACKUP = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-chunked.m3u8";
const MASTER = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked",FRAME-RATE=60.000\n${BACKUP}\n`;
const iso = (live: number) => new Date(T0 + live * 2000).toISOString();

// the stream: each break's ads cover LIVE segments and hold one more ad segment than that; GAP live segments between two
const LIVE = 3, GAP = 4, START = 20;
type Item = { live?: number; ad?: string; at: number };
const items: Item[] = [];
for (let n = 1; n < START; n++) items.push({ live: n, at: n });
const breaks: { from: number; to: number }[] = [];
let edge = START;
for (let b = 0; b < 4; b++) {
  breaks.push({ from: edge, to: edge + LIVE });
  for (let i = 0; i <= LIVE; i++) items.push({ ad: `${b}-${i}`, at: edge + Math.min(i, LIVE - 0.1) });
  edge += LIVE;
  for (let i = 0; i < GAP; i++) items.push({ live: edge, at: edge++ });
}

// the page's playlist up to item `last`: from the oldest ad block still held, 8 items at least
const page = (last: number) => {
  let first = Math.max(0, last - 7);
  while (first > 0 && items[first - 1].ad) first--;
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:5", `#EXT-X-MEDIA-SEQUENCE:${first}`];
  if (items[first].live) lines.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${items[first].live}`);
  let ad = false;
  for (const item of items.slice(first, last + 1)) {
    if (item.ad && !ad) {
      const b = breaks[Number(item.ad.split("-")[0])];
      lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-${b.from}",CLASS="twitch-stitched-ad",START-DATE="${iso(b.from)}",DURATION=${(LIVE * 2).toFixed(3)}`);
      lines.push(`#EXT-X-DATERANGE:ID="source-${b.from}",CLASS="twitch-stream-source",START-DATE="${iso(b.from)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="Amazon|AD"`, "#EXT-X-DISCONTINUITY");
    } else if (!item.ad && ad) {
      lines.push(`#EXT-X-DATERANGE:ID="live-${item.live}",CLASS="twitch-stream-source",START-DATE="${iso(item.live!)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"`, "#EXT-X-DISCONTINUITY", `#EXT-X-TWITCH-LIVE-SEQUENCE:${item.live}`);
    }
    ad = !!item.ad;
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(item.at)}`, `#EXTINF:2.000,${item.ad ? "Amazon|AD" : "live"}`, `https://seg.example/${item.ad ? `ad-${item.ad}` : `live-${item.live}`}.ts`);
  }
  return lines.join("\n");
};
const backup = (live: number) => {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:5", `#EXT-X-MEDIA-SEQUENCE:${live - 7}`, `#EXT-X-TWITCH-LIVE-SEQUENCE:${live - 7}`];
  for (let n = live - 7; n <= live; n++) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(n)}`, "#EXTINF:2.000,live", `https://seg.example/backup-${n}.ts`);
  return lines.join("\n");
};

let now = 0;
const events: string[] = [];
const player = new Player({
  logger: () => {}, postMessage: () => {}, events: true,
  emit: (e: any) => ["segmentRepeat", "sequenceRestart", "sequenceShifted", "earlyRelease"].includes(e.type) && events.push(`${e.type} ${e.count}`),
  request: async (url: string) => new Response(url === BACKUP ? backup(now) : ""),
} as any);
player.setSettings({ whitelist: [], backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false, homeBackups: false, androidBackups: false, archiveFallback: false } as any);
player.setChannel("channel");
const stream = player.currentStream();
stream.setStreamAccess(MASTER, StreamType.FRONTPAGE);
stream.createStreamAccess = (async () => stream.setStreamAccess(MASTER, StreamType.FRONTPAGE)) as any;

let had: { number: number; live: number } | null = null;
for (let last = START - 3; last < items.length; last++) {
  now = Math.floor(items[last].at);
  events.length = 0;
  const given = (await player.onFetch(page(last), MAIN)).split("\n");
  const sequence = Number(given.find((l) => l.startsWith("#EXT-X-MEDIA-SEQUENCE:"))!.split(":")[1]);
  const uris = given.filter((l) => l && !l.startsWith("#"));
  const listed = uris.map((uri, i) => ({ number: sequence + i, live: Number(/(?:live|backup)-(\d+)\.ts/.exec(uri)?.[1] ?? NaN) })).filter((s) => !Number.isNaN(s.live));
  const restarted = events.some((e) => /segmentRepeat|sequenceRestart/.test(e));
  const next: { number: number; live: number } | undefined = had && !restarted ? listed.find((s) => s.number > had!.number) : undefined;
  const step = next && had ? next.live - had.live : null;
  const newest = listed[listed.length - 1];
  if (newest && (!had || restarted || newest.number > had.number)) had = newest;
  console.log(`page up to ${items[last].ad ? `ad ${items[last].ad}` : `live ${items[last].live}`}`.padEnd(20), (uris[0].includes("backup") ? "backup" : "page").padEnd(7),
    `number - live ${newest ? newest.number - newest.live : "?"}`, step == null ? "" : step === 1 ? "goes on" : step > 1 ? `SKIPS ${step - 1} live segment` : `REPEATS ${1 - step}`, events.join(", "));
}
