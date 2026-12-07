"""The ad block Twitch holds after a stitched break (B-066, T-849).

Reads the media playlists the level 3 recorder kept (`serverTexts.jsonl`, one JSON line per playlist Twitch sent) and,
per media playlist URL, finds the polls whose first segment is an ad segment and whose stitched ads are over: a
`twitch-stream-source` DATERANGE with X-TV-TWITCH-STREAM-SOURCE="live" starting after the last `twitch-stitched-ad`
START-DATE. For each such run it prints how long the block stayed after the marker, how many live segments queued
behind it, when the second one came, and, when the recorder kept the first poll without ad segments after it, whether
that poll numbers the segments both list as the last held poll numbered them.

    python docs/findings/probes/held_block_probe.py ~/purple-recordings [--fixture DIR]

`--fixture DIR` writes the last held poll and the first poll after it of the first run where both list common
segments, with URIs reduced to their path (no query) and attribute URLs removed, as `held.m3u8` and
`after.m3u8`; `serviceWorker/test/harness/sanitize.ts` finishes them for the fixtures.
"""
import argparse
import collections
import json
import os
import re
import statistics
import sys
from datetime import datetime


def ms(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000


def attr(line, name):
    m = re.search(name + r'="([^"]*)"', line)
    return m.group(1) if m else ""


def read(text):
    lines = text.split("\n")
    last_ad, lives = 0, []
    for line in lines:
        if not line.startswith("#EXT-X-DATERANGE:"):
            continue
        start = attr(line, "START-DATE")
        if not start:
            continue
        if 'CLASS="twitch-stitched-ad"' in line:
            last_ad = max(last_ad, ms(start))
        elif 'CLASS="twitch-stream-source"' in line and attr(line, "X-TV-TWITCH-STREAM-SOURCE") == "live":
            lives.append(ms(start))
    resume = min([t for t in lives if last_ad and t > last_ad], default=0)
    segments = []
    for i, line in enumerate(lines):
        if line.startswith("#EXTINF") and i + 1 < len(lines):
            segments.append((line.rstrip().endswith(",live"), lines[i + 1].strip()))
    m = re.search(r"#EXT-X-MEDIA-SEQUENCE:(\d+)", text)
    return resume, segments, int(m.group(1)) if m else None


def trailing(segments):
    count = 0
    for live, _ in reversed(segments):
        if not live:
            break
        count += 1
    return count


def runs_of(path):
    rows = [json.loads(line) for line in open(path)]
    by_url = collections.defaultdict(list)
    for row in rows:
        by_url[(row.get("load"), row["url"].split("?")[0])].append(row)
    for polls in by_url.values():
        run = None
        for row in polls:
            resume, segments, sequence = read(row["text"])
            ads = any(not live for live, _ in segments)
            if ads and resume and segments and not segments[0][0]:
                live = trailing(segments)
                if run is None:
                    run = {"session": os.path.dirname(path), "first": row["at"], "polls": 0, "trail": 0}
                run["polls"] += 1
                run["trail"] = max(run["trail"], live)
                run["last"] = (row, segments, sequence)
                run["lastAt"] = row["at"]
                if live >= 2 and "second" not in run:
                    run["second"] = row["at"]
                continue
            if run is not None:
                if not ads and sequence is not None:
                    held_row, held_segments, held_sequence = run["last"]
                    numbers = {uri: held_sequence + i for i, (_, uri) in enumerate(held_segments)}
                    common = [numbers[uri] == sequence + i for i, (_, uri) in enumerate(segments) if uri in numbers]
                    run["common"], run["same"] = len(common), sum(common)
                    run["after"] = row
                yield run
                run = None
        if run is not None:
            yield run


def strip(text):
    out = []
    for line in text.split("\n"):
        line = re.sub(r'(X-TV-TWITCH-[A-Z-]*URL)="[^"]*"', r'\1="URL"', line)
        out.append(re.sub(r'(https://[^\s"?]+)\?[^\s"]*', r"\1", line))
    return "\n".join(out)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("root")
    parser.add_argument("--fixture")
    args = parser.parse_args()
    files = sorted(
        os.path.join(d, f)
        for d, _, names in os.walk(os.path.expanduser(args.root))
        for f in names
        if f == "serverTexts.jsonl" and "sim" not in d
    )
    runs = [run for path in files for run in runs_of(path)]
    breaks = [run for run in runs if run["polls"] >= 8]
    held = [(run["lastAt"] - run["first"]) / 1000 for run in breaks]
    second = [(run.get("second", run["first"]) - run["first"]) / 1000 for run in breaks]
    compared = [run for run in runs if run.get("common")]
    print(f"recordings {len(files)}, runs {len(runs)}, breaks (8 polls or more) {len(breaks)} in {len({r['session'] for r in breaks})} sessions")
    if held:
        deciles = statistics.quantiles(held, n=10)
        print(f"block after the marker: min {min(held):.1f} s, p10 {deciles[0]:.1f}, median {statistics.median(held):.1f}, p90 {deciles[-1]:.1f}, max {max(held):.1f}")
        print(f"second live segment after the marker: median {statistics.median(second):.1f} s, p90 {statistics.quantiles(second, n=10)[-1]:.1f}, max {max(second):.1f}")
        print(f"live segments behind the block: max per break median {statistics.median(r['trail'] for r in breaks)}")
    print(f"first poll after the block with common segments: {len(compared)} runs, {sum(r['common'] for r in compared)} segments, {sum(r['same'] for r in compared)} under the same number")
    if args.fixture and compared:
        run = max(compared, key=lambda r: r["common"])
        os.makedirs(args.fixture, exist_ok=True)
        with open(os.path.join(args.fixture, "held.m3u8"), "w", newline="\n") as out:
            out.write(strip(run["last"][0]["text"]))
        with open(os.path.join(args.fixture, "after.m3u8"), "w", newline="\n") as out:
            out.write(strip(run["after"]["text"]))
        print("fixture from", run["session"], file=sys.stderr)


if __name__ == "__main__":
    main()
