// T-864 (2026-12-09): the page's media playlist of a recorded soak session, poll by poll at its recorded time, through
// the worker with every backup type answering ads, and the breaks it gives (adState on to off), blank segments and
// restarts. The page's playlist is the most polled media URL of `server.jsonl`; its text is the server's where the
// recorder kept it (`serverTexts.jsonl`, polls with ad markers) and, for the clean polls between them, a live playlist
// rebuilt from `server.jsonl`'s sequence and segment count. Each new URI of the playlist Purple gives is fetched once.
//
//   TZ=America/Sao_Paulo SESSION=<session folder> bun test ./docs/findings/probes/channel_br_replay_probe.ts
//
// For another version, copy this file into a worktree of it (`git worktree add <dir> <commit>`, `node_modules` linked)
// and run it there.
import { expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { silenceConsole } from "../../../serviceWorker/test/harness/console";
import { fixture } from "../../../serviceWorker/test/harness/fixtures";
import { createWorkerScope } from "../../../serviceWorker/test/harness/worker-scope";
import { StreamType } from "../../../serviceWorker/src/modules/stream/interface/stream.enum";

const HOST = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/";
const USHER = "https://usher.ttvnw.net/api/channel/hls/channel.m3u8?token=PAGE_TOKEN&sig=PAGE_SIG";
const MAIN = `${HOST}chunked.m3u8`;
const BLANK_BYTES = 1137;
const masterFor = (prefix: string) => fixture("m3u8/master-video-weaver.m3u8").replaceAll(HOST, HOST + prefix);
const uris = (text: string) => text.split("\n").filter((line) => line && !line.startsWith("#"));
// silenceConsole mutes console: the result goes straight to stdout
const print = (line: string) => process.stdout.write(line + "\n");
const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 8);

silenceConsole(["log", "warn", "error", "info", "debug"]);

type Poll = { wall: number; text: string; real: boolean };

function polls(directory: string): Poll[] {
  const read = (name: string): any[] =>
    readFileSync(join(directory, `${name}.jsonl`), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const bare = (url: string) => url.split("?")[0];
  const media = read("server").filter((r) => r.playlist?.type === "media");
  const counts = new Map<string, number>();
  for (const r of media) counts.set(`${r.worker} ${bare(r.url)}`, (counts.get(`${r.worker} ${bare(r.url)}`) ?? 0) + 1);
  const page = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const mine = (r: any) => `${r.worker} ${bare(r.url)}` === page;
  const texts = new Map<number, string>();
  for (const r of read("serverTexts")) if (mine(r) && !texts.has(r.wall)) texts.set(r.wall, r.text);
  const walls = [...texts.keys()].sort((a, b) => a - b);
  const used = new Set<number>();
  const iso = (ms: number) => new Date(ms).toISOString();
  const clean = (seq: number, count: number, wall: number) => {
    const lines = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-TARGETDURATION:6",
      `#EXT-X-MEDIA-SEQUENCE:${seq}`,
      `#EXT-X-TWITCH-LIVE-SEQUENCE:${seq}`,
      `#EXT-X-DATERANGE:ID="playlist-creation-${Math.floor(wall / 1000)}",CLASS="timestamp",START-DATE="${iso(wall)}",END-ON-NEXT=YES,X-SERVER-TIME="${(wall / 1000).toFixed(2)}"`,
    ];
    for (let i = 0; i < count; i++) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(wall - (count - i) * 2000 - 3000)}`, "#EXTINF:2.000,live", `https://video-edge.example/v1/segment/live-${seq + i}.ts`);
    return lines.join("\n") + "\n";
  };
  const out: Poll[] = [];
  for (const r of media.filter(mine)) {
    const hit = walls.find((wall) => Math.abs(wall - r.wall) <= 300 && !used.has(wall));
    if (hit !== undefined) {
      used.add(hit);
      out.push({ wall: r.wall, text: texts.get(hit)!, real: true });
    } else if (r.playlist.mediaSequence != null && r.playlist.segments) out.push({ wall: r.wall, text: clean(r.playlist.mediaSequence, r.playlist.segments, r.wall), real: false });
  }
  return out;
}

test.skipIf(!process.env.SESSION)("the recorded page's playlist through the worker", async () => {
  const input = polls(process.env.SESSION!);
  setSystemTime(new Date(input[0].wall - 5000));
  const worker = createWorkerScope(undefined, { productDefaults: true });
  const preroll = fixture("m3u8/media-ssai-preroll.m3u8");
  const types = [StreamType.FRONTPAGE, StreamType.PICTURE];
  worker.twitch.master("channel", fixture("m3u8/master-video-weaver.m3u8"));
  for (const type of types) {
    worker.twitch.master("channel", masterFor(`${type}-`), type);
    worker.twitch.mediaPlaylist(`${HOST}${type}-chunked.m3u8`, preroll.replaceAll("/adsquared/ad-", `/adsquared/${type}-`));
  }
  worker.send("setSettings", { whitelist: [], toggleProxy: false, proxyUrl: "", debug: true, backupPlayerTypes: types, androidBackups: false });
  await worker.text(USHER);

  const fetched = new Set<string>();
  const breaks: { start: number; end?: number; kind?: string; roll?: string; blankListed: number; blankFetched: number; restarts: string[] }[] = [];
  let open: (typeof breaks)[number] | undefined;
  let seen = 0;
  for (const poll of input) {
    setSystemTime(new Date(poll.wall));
    worker.twitch.mediaPlaylist(MAIN, poll.text);
    const given = await worker.text(MAIN);
    let blankFetched = 0;
    for (const uri of uris(given)) {
      if (fetched.has(uri)) continue;
      fetched.add(uri);
      if ((await (await worker.fetch(uri)).arrayBuffer()).byteLength === BLANK_BYTES) blankFetched++;
    }
    await Bun.sleep(1);
    // F-37's restart comes at the poll that ends the break, after its adState: it counts in the break just ended
    let ended: (typeof breaks)[number] | undefined;
    for (const message of worker.posted.slice(seen) as any[]) {
      const current = open ?? ended;
      if (message.type === "adState" && message.blocking && !open) breaks.push((open = { start: poll.wall, kind: message.kind, roll: message.roll, blankListed: 0, blankFetched: 0, restarts: [] }));
      else if (message.type === "adState" && !message.blocking && open) (open.end = poll.wall), (ended = open), (open = undefined);
      else if (message.type === "purpleEvent" && current) {
        if (message.event.type === "blankInserted") current.blankListed += message.event.count ?? 0;
        if (/Restart|Repeat/.test(message.event.type)) current.restarts.push(`${message.event.type} ${message.event.count ?? ""} at ${clock(poll.wall)}`);
      }
    }
    seen = worker.posted.length;
    if (open) open.blankFetched += blankFetched;
  }
  print(`${input.length} polls, ${input.filter((p) => p.real).length} server texts`);
  for (const b of breaks) {
    const end = b.end ?? input[input.length - 1].wall;
    print(`${clock(b.start)} to ${clock(end)} ${Math.round((end - b.start) / 1000)} s ${b.kind} ${b.roll ?? ""} blankInserted ${b.blankListed} blank fetched ${b.blankFetched} ${b.restarts.join(", ")}${b.end ? "" : " (open at the end)"}`);
  }
  expect(breaks.length).toBeGreaterThanOrEqual(0);
});
