// Another flow of the same stream at every poll, and which stitches an EXT-X-DISCONTINUITY would mark (T-876, 2026-12-26).
//
//   bun docs/findings/probes/flow_change_mark_probe.ts
//
// Four flows list the same live segments, each under its own numbers; each poll (one a second, a live segment every two)
// takes one of them at random. A player takes the numbers after the last one it has, two a poll at most. Counted: live
// segments it gets again and live segments it goes past, and how many of those came with no mark before them. Two rules:
// av_content_probe.py's --mark (read from that file), which goes by the numbers of the last playlist given, and one that
// goes by the last segment the player downloaded. No browser: what a player does with a mark a second is not shown here.
import { readFileSync } from "node:fs";
const py = readFileSync(new URL("./av_content_probe.py", import.meta.url), "utf8");
const from = py.indexOf("  let given = null, marks = null;"), to = py.indexOf("  // --turns:", from);
type Marker = { mark: (s: string) => string; took: (number: number, live: number) => void };
const prototype = (): Marker => ({ mark: new Function("av", py.slice(from, to) + "; return marked;")({ post: () => {} }), took: () => {} });
// by what the player downloaded: a mark before the first number it does not have, when that is not the live segment after its last one
const byDownload = (): Marker => {
  let had: { number: number; live: number } | null = null;
  return { took: (number, live) => { had = { number, live }; }, mark: (body) => {
    if (!had) return body;
    const lines = body.split("\n"), v = (n: string) => Number(lines.find((l) => l.startsWith(n))!.slice(n.length));
    const first = v("#EXT-X-MEDIA-SEQUENCE:"), live = v("#EXT-X-TWITCH-LIVE-SEQUENCE:"), next = Math.max(had.number + 1, first);
    if (live + next - first === had.live + 1) return body;
    const out: string[] = []; let n = first;
    for (const l of lines) { if (l.startsWith("#EXTINF:") || l.startsWith("#EXT-X-TWITCH-PREFETCH:")) { if (n === next) out.push("#EXT-X-DISCONTINUITY"); n++; } out.push(l); }
    return out.join("\n");
  } };
};
const playlist = (flow: number, base: number, newest: number) => {
  const l = newest - 7, out = ["#EXTM3U", `#EXT-X-MEDIA-SEQUENCE:${l + base}`, `#EXT-X-TWITCH-LIVE-SEQUENCE:${l}`];
  for (let n = l; n <= newest; n++) out.push("#EXTINF:2.000,live", `https://x/f${flow}-${n}.ts`);
  return [...out, `#EXT-X-TWITCH-PREFETCH:https://x/f${flow}-${newest + 1}.ts`, `#EXT-X-TWITCH-PREFETCH:https://x/f${flow}-${newest + 2}.ts`].join("\n");
};
const rows: Record<string, unknown>[] = [];
for (const [name, bases] of [["numbers aligned", [0, 0, 0, 0]], ["page 1 ahead", [1, 0, 0, 0]], ["each flow its own", [0, 1, 2, 3]]] as const)
  for (const [how, make] of [["prototype", prototype], ["by download", byDownload]] as const) {
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const t = { changes: 0, taken: 0, repeats: 0, repeatsUnmarked: 0, skips: 0, skipsUnmarked: 0, marks: 0 };
    for (let run = 0; run < 300; run++) {
      const m = make(); let last: { number: number; live: number } | null = null, was = -1;
      for (let poll = 0; poll < 40; poll++) {   // a poll a second, a live segment every two
        const f = Math.floor(rnd() * 4); if (was >= 0 && was !== f) t.changes++; was = f;
        let n = Number(/MEDIA-SEQUENCE:(\d+)/.exec(playlist(f, bases[f], 1000 + (poll >> 1)))![1]), disc = false, took = 0;
        for (const l of m.mark(playlist(f, bases[f], 1000 + (poll >> 1))).split("\n")) {
          if (l === "#EXT-X-DISCONTINUITY") { disc = true; continue; }
          const own = /-(\d+)\.ts/.exec(l); if (!own) continue;
          const live = Number(own[1]);
          if ((!last || n > last.number) && took < 2) {
            if (last) { t.taken++; if (disc) t.marks++;
              if (live <= last.live) { t.repeats++; if (!disc) t.repeatsUnmarked++; } else if (live > last.live + 1) { t.skips++; if (!disc) t.skipsUnmarked++; } }
            last = { number: n, live }; m.took(n, live); took++;
          }
          n++; disc = false;
        }
      }
    }
    rows.push({ name, how, ...t });
  }
console.table(rows);
