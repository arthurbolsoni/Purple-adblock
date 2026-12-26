// F-65 (T-881, #114): the EXT-X-DISCONTINUITY where the player goes on in another flow of the stream that numbers it
// differently. By the segment the player downloaded last: the flow can change at every playlist.
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { StitchMarks } from "../../../../src/modules/player/stitch-marks";

const T0 = Date.parse("2026-12-26T00:00:00.000Z");
const URL_ = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/main.m3u8";
const MARK = "#EXT-X-DISCONTINUITY";

// `flow`'s playlist: 8 segments up to live number `edge` and one prefetch line, numbered `ahead` past the live numbers
const playlist = (flow: string, edge: number, ahead = 0, { ad = false, live = true } = {}) => {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", `#EXT-X-MEDIA-SEQUENCE:${edge - 7 + ahead}`, ...(live ? [`#EXT-X-TWITCH-LIVE-SEQUENCE:${edge - 7}`] : [])];
  for (let n = edge - 7; n <= edge; n++) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(T0 + n * 2000).toISOString()}`, `#EXTINF:2.000,${ad && n === edge ? "Amazon|AD" : "live"}`, `https://seg.example/${flow}-${n}.ts`);
  return [...lines, `#EXT-X-TWITCH-PREFETCH:https://seg.example/${flow}-${edge + 1}.ts`, ""].join("\n");
};
// what a playlist lists: number, live number, and whether a mark is right before its first line
const listed = (text: string) => {
  let number = Number(/MEDIA-SEQUENCE:(\d+)/.exec(text)![1]), marked = false;
  return text.split("\n").flatMap((line) => {
    if (line === MARK) marked = true;
    const uri = line.startsWith("#EXT-X-TWITCH-PREFETCH:") ? line.slice(23) : line.startsWith("#") || !line ? null : line;
    if (!uri) return [];
    const segment = { number: number++, live: Number(/-(\d+)\.ts/.exec(uri)![1]), uri, marked };
    marked = false;
    return [segment];
  });
};
const having = (text: string, uri: string) => {
  const marks = new StitchMarks();
  marks.given(text, URL_);
  marks.downloaded(uri);
  return marks;
};

describe("StitchMarks", () => {
  // the player has live 100 as number 100; the page's playlist after the break has it as 101
  const had = () => having(playlist("backup", 99), "https://seg.example/backup-100.ts");

  test("the next number is a live segment the player has: a mark before that segment's first line, every other line as it was", () => {
    const page = playlist("page", 101, 1);
    const marked = had().mark(page, URL_)!;

    expect(marked.again).toBe(1);
    expect(listed(marked.text).filter((s) => s.marked).map((s) => [s.number, s.live])).toEqual([[101, 100]]);
    const lines = marked.text.split("\n"), at = lines.indexOf(MARK);
    expect(lines[at + 1]).toBe(`#EXT-X-PROGRAM-DATE-TIME:${new Date(T0 + 100 * 2000).toISOString()}`);
    expect(lines.filter((_, i) => i !== at).join("\n")).toBe(page);
  });

  test("the next number is a prefetch line: the mark goes before it", () => {
    const marked = had().mark(playlist("page", 99, 1), URL_)!;

    expect(marked.text.split("\n").slice(-3)).toEqual([MARK, "#EXT-X-TWITCH-PREFETCH:https://seg.example/page-100.ts", ""]);
  });

  test("the next number is past the live segment that comes next: marked too, with the segments passed as a negative count", () => {
    const marked = had().mark(playlist("page", 103, -1), URL_)!;

    expect(marked.again).toBe(-1);
    expect(listed(marked.text).filter((s) => s.marked).map((s) => [s.number, s.live])).toEqual([[101, 102]]);
  });

  test("a mark the segment has already is not doubled", () => {
    const page = playlist("page", 101, 1).replace(/(#EXT-X-PROGRAM-DATE-TIME:\S+\n#EXTINF:2.000,live\nhttps:\/\/seg.example\/page-100.ts)/, `${MARK}\n$1`);

    expect(had().mark(page, URL_)!.text).toBe(page);
  });

  test("nothing to mark: the same numbers in another flow, no number past the player's, ad segments, no live numbers, nothing downloaded", () => {
    expect(had().mark(playlist("popout", 101), URL_)).toBeNull();
    expect(had().mark(playlist("page", 98, 1), URL_)).toBeNull();
    expect(had().mark(playlist("page", 101, 1, { ad: true }), URL_)).toBeNull();
    expect(had().mark(playlist("page", 101, 1, { live: false }), URL_)).toBeNull();
    expect(new StitchMarks().mark(playlist("page", 101, 1), URL_)).toBeNull();
  });

  test("after a restart, until the player downloads again: nothing", () => {
    const marks = had();
    marks.restarted();

    expect(marks.mark(playlist("page", 101, 1), URL_)).toBeNull();
  });

  test("a URL of no playlist given changes nothing", () => {
    const marks = had();
    marks.downloaded("https://seg.example/other.ts");

    expect(marks.mark(playlist("page", 101, 1), URL_)!.again).toBe(1);
  });

  // the maintainer's question: every playlist can come from another flow
  test("another flow at every playlist, each on numbers of its own: no live segment again or passed without a mark, no mark elsewhere", () => {
    fc.assert(
      fc.property(fc.array(fc.record({ flow: fc.integer({ min: 0, max: 3 }), late: fc.boolean(), takes: fc.integer({ min: 0, max: 2 }) }), { minLength: 5, maxLength: 40 }), (polls) => {
        const marks = new StitchMarks();
        let last: { number: number; live: number } | null = null;
        polls.forEach(({ flow, late, takes }, i) => {
          const text = playlist(`f${flow}`, 1000 + (i >> 1) - (late ? 1 : 0), flow);
          const given = marks.mark(text, URL_)?.text ?? text;
          marks.given(given, URL_);
          for (const segment of listed(given).filter((s) => !last || s.number > last.number).slice(0, takes)) {
            // with the same numbers, segments that left the window are a jump the numbers show: Twitch's own, not marked
            if (last) expect(segment.marked).toBe(segment.live !== last.live + 1 && segment.number - segment.live !== last.number - last.live);
            marks.downloaded(segment.uri);
            last = segment;
          }
        });
      }),
    );
  });
});
