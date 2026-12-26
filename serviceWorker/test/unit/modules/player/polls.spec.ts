// T-831 and T-832: what Player gives the player across polls. Level 1 reproductions of the faults the Quint model of the
// polls (test/model/player.qnt) found: polls that overlap, and the end of a break whose last playlists were the page's.
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test, jest } from "bun:test";
import { Player } from "../../../../src/modules/player/player";
import { StreamType } from "../../../../src/modules/stream/interface/stream.enum";
import { readSegments } from "../../../../src/modules/player/segments";
import { newestNumber } from "../../../../src/modules/player/sequence";

const T0 = Date.parse("2026-11-08T00:00:00.000Z");
const MAIN = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/main.m3u8";
const FRONTPAGE = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/frontpage-chunked.m3u8";
const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked",FRAME-RATE=60.000
${FRONTPAGE}
`;

// 8 segments ending at live number `edge`; MEDIA-SEQUENCE = live number + `ahead`; `ads`: live numbers that are ad
// segments, under a twitch-stitched-ad DATERANGE as in the page's playlist during a break (B-034); `shift`: ms added to
// every PROGRAM-DATE-TIME (B-057)
const playlist = (edge: number, ahead = 0, ads: number[] = [], shift = 0) => {
  const first = edge - 7;
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first + ahead}`, `#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`];
  if (ads.length) {
    const start = new Date(T0 + Math.min(...ads) * 2000 + shift).toISOString();
    lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${start}",DURATION=${(ads.length * 2).toFixed(3)}`);
  }
  for (let n = first; n <= edge; n++) {
    const ad = ads.includes(n);
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(T0 + n * 2000 + shift).toISOString()}`, `#EXTINF:2.000,${ad ? "Amazon|AD" : "live"}`, `https://seg.example/${ad ? "ad" : "live"}-${n}.ts`);
  }
  return lines.join("\n");
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// a Player whose backup requests wait for the test (`pending`, in the order they were made) or answer at once (`answer`)
const setup = () => {
  const posted: string[] = [];
  const pending: { resolve: (body: string) => void }[] = [];
  const state = { answer: null as string | null };
  const player = new Player({
    logger: () => {},
    postMessage: (message: any) => posted.push(message.type),
    request: ((url: string) => {
      if (url !== FRONTPAGE) return Promise.resolve(new Response(""));
      if (state.answer != null) return Promise.resolve(new Response(state.answer));
      return new Promise<Response>((resolve) => pending.push({ resolve: (body) => resolve(new Response(body)) }));
    }) as any,
  } as any);
  player.setSettings({ whitelist: [], toggleProxy: false, proxyUrl: "", backupPlayerTypes: [StreamType.FRONTPAGE], lowQualityFallback: false } as any);
  player.setChannel("channel");
  const stream = player.currentStream();
  const access = () => stream.setStreamAccess(master, StreamType.FRONTPAGE);
  access();
  // a new token brings the frontpage master back (Purple drops a server whose playlist had ads)
  stream.createStreamAccess = (async () => access()) as any;
  return { player, posted, pending, state, access };
};

// answers the backup requests as the polls make them, in the order given, until `done` settles: "first" the oldest
// request pending, "last" the newest. `bodies[i]`: the answer to the i-th request made.
const answerAll = async (pending: { resolve: (body: string) => void }[], bodies: string[], order: "first" | "last", done: Promise<unknown>) => {
  let finished = false;
  done.then(() => (finished = true));
  let asked = 0;
  const seen = new Map<{ resolve: (body: string) => void }, number>();
  while (!finished) {
    await tick();
    for (const request of pending) if (!seen.has(request)) seen.set(request, asked++);
    const request = order === "first" ? pending.shift() : pending.pop();
    if (request) request.resolve(bodies[seen.get(request)!]);
  }
};

beforeEach(() => {
  spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  setSystemTime();
});

describe("T-831: polls that overlap", () => {
  // the page's playlist with ads is numbered 100 to 107 (its last two segments are ads); a clean backup ends at 91
  const ADS = playlist(101, 6, [100, 101]);
  const CLEAN = playlist(91);

  test("each poll records the source of the playlist it gave, the first poll's backup answered first", async () => {
    const { player, posted, pending, state, access } = setup();
    // poll A's backup is clean (A gives the backup); poll B's has ads (B gives the page's playlist, blanked)
    const a = player.onFetch(ADS, MAIN);
    await tick();
    const b = player.onFetch(ADS, MAIN); // starts while A waits for its backup
    await answerAll(pending, [CLEAN, ADS], "first", Promise.all([a, b]));
    const [outA, outB] = [await a, await b];
    expect(outA).toContain("live-91.ts");
    expect(outB).toContain("ad-100.ts"); // the page's playlist, its ad segments blanked when fetched

    // the next poll: a clean backup numbered below the page's playlist B gave. The player's last playlist was the page's,
    // so a source that changes to numbers that go back is F-24's restart
    setSystemTime(Date.now() + 6000); // past F-10: the frontpage type is left out for 5 s after a backup with ads
    access();
    posted.length = 0;
    state.answer = CLEAN;
    await player.onFetch(ADS, MAIN);
    expect(posted).toContain("pause");
  });

  test("a slower poll does not give the player an older playlist after a newer one", async () => {
    const { player, pending } = setup();
    // both backups have ads, so both polls give the page's playlist: poll A's numbered up to 107, poll B's, started
    // later, up to 111; B's backup answers first
    const olderPage = playlist(101, 6, [100, 101]);
    const newerPage = playlist(105, 6, [104, 105]);
    const given: (number | null)[] = [];
    const a = player.onFetch(olderPage, MAIN).then((text) => given.push(newestNumber(text)));
    await tick();
    const b = player.onFetch(newerPage, MAIN).then((text) => given.push(newestNumber(text)));
    await answerAll(pending, [olderPage, newerPage], "last", Promise.all([a, b]));
    expect(given).toEqual([107, 111]);
  });
});

// the live segment under `number` in a playlist Purple gave (null: an ad, a blanked one or none)
const contentAt = (text: string, number: number, player: Player): number | null => {
  const lines = text.split("\n");
  const first = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)![1]);
  const segment = readSegments(lines)[number - first];
  const uri = segment ? lines[segment.uri].trim() : "";
  const live = /\/live-(\d+)\.ts$/.exec(uri);
  return live && !player.isBlankSegment(uri) ? Number(live[1]) : null;
};

type Poll = { page: string; backup: string; ms: number };

// the polls through one Player, with a player that asks for the number after the last one it fetched. Returns what it
// fetched again (a live segment at or behind the newest it already had), the live segments it went past without getting
// them, and how many times Purple restarted it.
const play = async (polls: Poll[]) => {
  let now = T0 + 1_000_000;
  setSystemTime(now);
  const { player, posted, state } = setup();
  let have = -1; // the last number the player fetched
  let haveLive = -1; // the newest live segment on its timeline
  const again: number[] = [];
  const skipped: number[] = [];
  let restarts = 0;
  for (const poll of polls) {
    now += poll.ms;
    setSystemTime(now);
    state.answer = poll.backup;
    const before = posted.length;
    const out = await player.onFetch(poll.page, MAIN);
    const restarted = posted.slice(before).includes("pause");
    if (restarted) restarts++;
    const newest = newestNumber(out)!;
    if (restarted || have < 0) {
      have = newest;
      haveLive = contentAt(out, newest, player) ?? haveLive;
      continue;
    }
    for (let n = have + 1; n <= newest; n++) {
      const live = contentAt(out, n, player);
      if (live == null) continue;
      for (let missed = haveLive + 1; missed < live; missed++) skipped.push(missed);
      if (live <= haveLive) again.push(live);
      else haveLive = live;
    }
    // T-833: a playlist that ends below the last number fetched (a backup behind, B-048): the player waits for the
    // number after it, it does not go back
    have = Math.max(have, newest);
  }
  return { again, skipped, restarts };
};

describe("T-832: the end of a break whose last playlists were the page's", () => {
  // the page's playlist numbers the stream as the backups do until the break is over, then 4 further ahead (B-054)
  const after = playlist(110, 4);

  test("blanked: no live segment fetched again, the player restarted instead", async () => {
    const { again, restarts } = await play([
      { page: playlist(103), backup: "", ms: 2000 },
      { page: playlist(105, 0, [104, 105]), backup: playlist(105, 0, [104, 105]), ms: 2000 },
      { page: playlist(106, 0, [104, 105, 106]), backup: playlist(106), ms: 6000 },
      { page: playlist(108, 0, [104, 105, 106, 107, 108]), backup: playlist(108, 0, [107, 108]), ms: 6000 },
      { page: after, backup: "", ms: 2000 },
    ]);
    expect(again).toEqual([]);
    expect(restarts).toBe(1);
  });

  test("merged: no live segment fetched again, the player restarted instead", async () => {
    const { again, restarts } = await play([
      { page: playlist(103), backup: "", ms: 2000 },
      { page: playlist(105, 0, [104, 105]), backup: playlist(105, 0, [98]), ms: 6000 },
      { page: playlist(107, 0, [104, 105, 106, 107]), backup: playlist(107, 0, [100]), ms: 6000 },
      { page: after, backup: "", ms: 2000 },
    ]);
    expect(again).toEqual([]);
    expect(restarts).toBe(1);
  });

  test("a break that ends with the page's playlist right behind the last one needs no restart", async () => {
    // the page's playlist numbers the stream as before: nothing it lists is a segment the player has
    const { again, restarts } = await play([
      { page: playlist(103), backup: "", ms: 2000 },
      { page: playlist(105, 0, [104, 105]), backup: playlist(105, 0, [104, 105]), ms: 2000 },
      { page: playlist(108, 0, [104, 105, 106, 107, 108]), backup: playlist(108, 0, [107, 108]), ms: 6000 },
      { page: playlist(111), backup: "", ms: 2000 },
    ]);
    expect(again).toEqual([]);
    expect(restarts).toBe(0);
  });
});

describe("T-832: the end of a preroll", () => {
  // a preroll's playlist lists its ad segments first and the live ones after: the live segments after the ads are not
  // numbered by EXT-X-TWITCH-LIVE-SEQUENCE + their index (the ads are not in place of live segments), and the page's
  // playlist after the break numbers them otherwise (recorded on twitch.tv, 2026-11-08: a live number 22 behind)
  const preroll = (first: number, live: number, ads: number, segments: number) => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first}`, `#EXT-X-TWITCH-LIVE-SEQUENCE:${live}`];
    if (ads) lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${new Date(T0).toISOString()}",DURATION=${(ads * 2).toFixed(3)}`);
    for (let i = 0; i < segments; i++) {
      const ad = i < ads;
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(T0 + (first + i) * 2000).toISOString()}`, `#EXTINF:2.000,${ad ? "Amazon|AD" : "live"}`, `https://seg.example/${ad ? "ad" : "live"}-${first + i}.ts`);
    }
    return lines.join("\n");
  };

  test("live segments listed after the ad segments do not make the page's next playlist a repeat", async () => {
    const { again, restarts } = await play([
      { page: preroll(0, 5570, 6, 14), backup: "", ms: 2000 },
      { page: preroll(1, 5571, 6, 14), backup: "", ms: 2000 },
      // the break is over: the same numbers, a live number 22 lower
      { page: preroll(2, 5550, 0, 14), backup: "", ms: 2000 },
      { page: preroll(3, 5551, 0, 14), backup: "", ms: 2000 },
    ]);
    expect(again).toEqual([]);
    expect(restarts).toBe(0);
  });
});

describe("T-833: F-28 after a playlist that ends below the player's last number", () => {
  // 2.7.3 (T-832) keeps the newest live segment across playlists, and F-28 still reads the player's last number as the
  // newest number of the playlist given before. After a backup's playlist 2 segments behind (B-048), the next one up to
  // date looks like a repeat: the player has 105 and asks for 106, nothing it has comes again
  test("a backup behind, then up to date: no restart, no live segment fetched again", async () => {
    const { again, restarts } = await play([
      { page: playlist(103), backup: "", ms: 2000 },
      { page: playlist(105, 0, [104, 105]), backup: playlist(105), ms: 2000 },
      { page: playlist(106, 0, [104, 105, 106]), backup: playlist(104), ms: 2000 },
      { page: playlist(107, 0, [104, 105, 106, 107]), backup: playlist(107), ms: 2000 },
      { page: playlist(108, 0, [104, 105, 106, 107, 108]), backup: playlist(108), ms: 2000 },
    ]);
    expect(again).toEqual([]);
    expect(restarts).toBe(0);
  });

  // the player got 104 and 105 as the blank segment (the page's ad segments, F-14); a backup lists them as live later,
  // when the player is past them: it never had those live segments, and the page's playlist after the break that lists
  // them under new numbers (B-054) is no repeat
  test("live segments listed after the player got their numbers blank: no restart at the end of the break", async () => {
    const { again, restarts } = await play([
      { page: playlist(103), backup: "", ms: 2000 },
      { page: playlist(105, 0, [104, 105]), backup: playlist(105, 0, [104, 105]), ms: 2000 },
      // past F-10's 5 s without the backup that had ads
      { page: playlist(106, 0, [104, 105, 106]), backup: playlist(105), ms: 6000 },
      { page: playlist(107, 0, [104, 105, 106, 107]), backup: playlist(107, 0, [106, 107]), ms: 2000 },
      { page: playlist(110, 3), backup: "", ms: 2000 },
    ]);
    expect(again).toEqual([]);
    expect(restarts).toBe(0);
  });
});

describe("T-879: stitched breaks that follow each other before Twitch drops the block of the one before", () => {
  // the page's timeline: live segments up to 19, then 4 breaks with 4 live segments after each. A break has 4 ad
  // segments over 3 live ones, so the page numbers the stream one further ahead after it (B-054). F-38 releases each
  // block (its live marker is in, B-066), and with the next ads in the window by then no playlist is without ads
  type Item = { live?: number; ad?: number; edge: number }; // `ad`: its break; `edge`: the stream's newest live number
  const BREAKS = 4;
  const items: Item[] = Array.from({ length: 19 }, (_, i) => ({ live: i + 1, edge: i + 1 }));
  const starts: number[] = [];
  for (let edge = 20; starts.length < BREAKS; ) {
    const ad = starts.push(edge) - 1;
    for (const newest of [edge, edge + 1, edge + 2, edge + 2]) items.push({ ad, edge: newest });
    edge += 3;
    for (let i = 0; i < 4; i++, edge++) items.push({ live: edge, edge });
  }
  const iso = (n: number) => new Date(T0 + n * 2000).toISOString();

  // the page's playlist when `last` is its newest segment: 8 segments, an ad block kept whole
  const page = (last: number) => {
    let first = last - 7;
    while (items[first].ad != null && items[first - 1].ad === items[first].ad) first--;
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${first}`];
    if (items[first].live != null) lines.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${items[first].live}`);
    let inAds = false;
    items.slice(first, last + 1).forEach((item, i) => {
      if (item.ad != null && !inAds) {
        const start = iso(starts[item.ad]);
        lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-${item.ad}",CLASS="twitch-stitched-ad",START-DATE="${start}",DURATION=6.000`);
        lines.push(`#EXT-X-DATERANGE:ID="source-${item.ad}",CLASS="twitch-stream-source",START-DATE="${start}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="Amazon|AD"`, "#EXT-X-DISCONTINUITY");
      } else if (item.live != null && inAds) {
        lines.push(`#EXT-X-DATERANGE:ID="live-${item.live}",CLASS="twitch-stream-source",START-DATE="${iso(item.live)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"`);
        lines.push("#EXT-X-DISCONTINUITY", `#EXT-X-TWITCH-LIVE-SEQUENCE:${item.live}`);
      }
      inAds = item.ad != null;
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(item.live ?? item.edge)}`, `#EXTINF:2.000,${inAds ? "Amazon|AD" : "live"}`, `https://seg.example/${inAds ? `ad-${first + i}` : `live-${item.live}`}.ts`);
    });
    return lines.join("\n");
  };

  test("each break's backup is numbered as the page numbers the stream by then: no live segment skipped or fetched again, one restart a break", async () => {
    const polls = items.slice(16).map((item, i) => ({ page: page(16 + i), backup: playlist(item.edge), ms: 2000 }));
    expect(await play(polls)).toEqual({ again: [], skipped: [], restarts: BREAKS });
  });
});

describe("T-836: the page's playlist dated apart from the backups' (B-057)", () => {
  // the page dates its segments 1.5 s before the backups do; the backup has an ad segment of its own, so Purple gives
  // the page's playlist with its ad segments replaced (E5). By date-time the backup's 103 went under 104, after the
  // page's own 103: the player fetched 103 twice
  test("merged: no live segment fetched again, no restart", async () => {
    const { again, restarts } = await play([
      { page: playlist(103, 0, [], -1500), backup: "", ms: 2000 },
      { page: playlist(105, 0, [104, 105], -1500), backup: playlist(105, 0, [105]), ms: 2000 },
      { page: playlist(106, 0, [104, 105, 106], -1500), backup: "", ms: 2000 },
      { page: playlist(108, 0, [], -1500), backup: "", ms: 6000 },
    ]);
    expect(again).toEqual([]);
    expect(restarts).toBe(0);
  });
});
