// F-38 (T-849): the ad block Twitch holds after a stitched break, released early. The behavior of the reference script
// (`EarlyAdRelease`, on by default; `LiveMarkerBreakEnd`: getDeclaredAdWindow,
// getLiveMarkerAdOver, earlyReleasePlaylist), reimplemented, no code copied (docs/research.md).
//
// After the last stitched ad Twitch marks the playlist live again, with a twitch-stream-source DATERANGE whose
// X-TV-TWITCH-STREAM-SOURCE is "live" and whose START-DATE is the end of the ad, and keeps the ad segments at the front
// of the window, MEDIA-SEQUENCE frozen, while live segments queue behind them: 14 to 38 s after the marker (median
// 30 s) in 146 breaks, the second live segment 4 s after it (median). Then it drops the block in one step: the live
// segments keep the numbers they had behind it, EXT-X-TWITCH-LIVE-SEQUENCE moves to the header, the DISCONTINUITY
// before the first live segment goes, and EXT-X-TWITCH-ELAPSED-SECS grows by the seconds dropped (B-060, B-066).
// releaseHeldAds gives that playlist as soon as enough live segments follow the block.
import { detectAds } from "./ad-detector";
import { readSegments, type SegmentLines } from "./segments";

const DATERANGE = "#EXT-X-DATERANGE:";
const MEDIA_SEQUENCE = "#EXT-X-MEDIA-SEQUENCE:";
const LIVE_SEQUENCE = "#EXT-X-TWITCH-LIVE-SEQUENCE:";
const ELAPSED = "#EXT-X-TWITCH-ELAPSED-SECS:";
const DISCONTINUITY_SEQUENCE = "#EXT-X-DISCONTINUITY-SEQUENCE:";
// the DATERANGE classes of the ad: the stitched ad, its quartiles, the client-side ad slot
const AD_CLASSES = ["twitch-stitched-ad", "twitch-ad-quartile", "twitch-maf-ad"];

const attr = (line: string, name: string) => {
  const at = line.indexOf(`${name}="`);
  if (at < 0) return "";
  const start = at + name.length + 2;
  return line.slice(start, line.indexOf('"', start));
};

const isDiscontinuity = (line: string) => line === "#EXT-X-DISCONTINUITY";

// a DATERANGE of the ad: an ad class, or a twitch-stream-source that is not "live" (the ad's own source)
const isAdDaterange = (line: string) => {
  if (!line.startsWith(DATERANGE)) return false;
  const cls = attr(line, "CLASS");
  return AD_CLASSES.includes(cls) || (cls === "twitch-stream-source" && attr(line, "X-TV-TWITCH-STREAM-SOURCE") !== "live");
};

// the START-DATE (ms) of the last twitch-stitched-ad DATERANGE and of every "live" twitch-stream-source
function marks(text: string): { lastAd: number; lives: number[] } {
  let lastAd = 0;
  const lives: number[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith(DATERANGE)) continue;
    const start = Date.parse(attr(line, "START-DATE"));
    if (Number.isNaN(start)) continue;
    const cls = attr(line, "CLASS");
    if (cls === "twitch-stitched-ad") lastAd = Math.max(lastAd, start);
    else if (cls === "twitch-stream-source" && attr(line, "X-TV-TWITCH-STREAM-SOURCE") === "live") lives.push(start);
  }
  return { lastAd, lives };
}

// The moment the playlist is live again after its stitched ads: the earliest "live" twitch-stream-source that starts
// after the last twitch-stitched-ad starts. 0 with no stitched ad, or when no live source starts after the last one (an
// ad still playing, or a new one announced).
export function liveResumeAt(text: string): number {
  const { lastAd, lives } = marks(text);
  if (!lastAd) return 0;
  const after = lives.filter((time) => time > lastAd);
  return after.length ? Math.min(...after) : 0;
}

// Whether a stitched ad starts after `mark`, the live marker's time of a release: another break (T-879).
export const stitchedAdAfter = (text: string, mark: number): boolean => marks(text).lastAd > mark;

// how far before the live marker a live segment's PROGRAM-DATE-TIME can be and still count as after it
const MARK_SLACK_MS = 500;

// The index of the first segment of the live run that ends the playlist (segments.length when the last segment is not
// live): segments titled "live" that are not ads, or, with the live marker's time `mark`, titled "live" and dated from
// it (once the marker left the window, the ad's twitch-stream-source is the last one in it and makes them ads to
// detectAds, B-035)
function trailingLiveStart(segments: SegmentLines[], ads: Set<number>, mark = 0): number {
  const live = (segment: SegmentLines, index: number) =>
    segment.title === "live" && (!ads.has(index) || (mark > 0 && segment.time != null && segment.time >= mark - MARK_SLACK_MS));
  let first = segments.length;
  while (first > 0 && live(segments[first - 1], first - 1)) first--;
  return first;
}

// F-39: the playlist's stitched ads are over: Twitch marked it live again and `minLive` or more live segments end it
export function liveMarkerOver(text: string, minLive: number): boolean {
  if (!liveResumeAt(text)) return false;
  const segments = readSegments(text.split("\n"));
  const first = trailingLiveStart(segments, new Set(detectAds(text).adSegments));
  return segments.length - first >= minLive;
}

export type Release = {
  text: string;
  // segments dropped from the front, and their seconds
  dropped: number;
  seconds: number;
  // the URIs of the ad segments dropped, as written
  held: string[];
  // the live marker's time (ms), for the next polls of the same break
  mark: number;
};

// The playlist without the ad block held in front of its live segments, edited line by line (rule 3): every segment
// before the live run that ends it goes, when an ad segment is right before that run and `minLive` or more live
// segments are in it, with:
// - MEDIA-SEQUENCE raised by the segments dropped (each kept segment keeps its number), EXT-X-TWITCH-ELAPSED-SECS
//   raised by their seconds, EXT-X-DISCONTINUITY-SEQUENCE (when there is one) by the DISCONTINUITY lines dropped;
// - EXT-X-TWITCH-LIVE-SEQUENCE in the header, with the live number of the first kept segment (the ad segments take no
//   live number, B-060);
// - the ad's DATERANGE lines gone (stitched ad, quartiles, client-side slot, the ad's stream source), EXT-X-START gone;
// - the DISCONTINUITY before the first kept segment gone; the EXT-X-MAP in force at that segment kept, the ones before it
//   that only dropped segments use gone;
// - every other line as it was.
// `mark`: the live marker's time from an earlier poll of the break; with it, a playlist whose marker left the window
// is released too, unless a stitched ad starts after the marker (a new break). null when there is nothing to release.
export function releaseHeldAds(text: string, minLive: number, mark = 0): Release | null {
  const { lastAd } = marks(text);
  const resume = liveResumeAt(text);
  if (!resume && (!mark || lastAd > mark)) return null;

  const lines = text.split("\n");
  const trimmed = lines.map((line) => line.trim());
  const segments = readSegments(lines);
  const ads = new Set(detectAds(text).adSegments);
  const first = trailingLiveStart(segments, ads, resume || mark);
  if (first === 0 || first === segments.length || segments.length - first < minLive || !ads.has(first - 1)) return null;

  const sequenceLine = trimmed.findIndex((line) => line.startsWith(MEDIA_SEQUENCE));
  const sequence = sequenceLine < 0 ? NaN : Number(trimmed[sequenceLine].slice(MEDIA_SEQUENCE.length));
  if (!Number.isInteger(sequence)) return null;

  // the header ends where the first segment's own tags start (its PROGRAM-DATE-TIME, DISCONTINUITY or EXTINF)
  let headerEnd = segments[0].uri;
  for (let i = 0; i < segments[0].uri; i++) {
    const line = trimmed[i];
    if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:") || isDiscontinuity(line) || line.startsWith("#EXTINF:")) {
      headerEnd = i;
      break;
    }
  }
  const keepFrom = segments[first - 1].uri + 1;
  const firstUri = segments[first].uri;

  const live = liveNumber(trimmed, segments, first, ads);
  const seconds = segments.slice(0, first).reduce((sum, segment) => sum + segment.duration, 0);
  let lastMap = -1;
  for (let i = 0; i < keepFrom; i++) if (trimmed[i].startsWith("#EXT-X-MAP:")) lastMap = i;
  const keptMap = trimmed.slice(keepFrom, firstUri).some((line) => line.startsWith("#EXT-X-MAP:"));
  let discontinuities = 0;
  for (let i = headerEnd; i < firstUri; i++) if (isDiscontinuity(trimmed[i])) discontinuities++;

  const out: string[] = [];
  const headerHasLive = trimmed.slice(0, headerEnd).some((line) => line.startsWith(LIVE_SEQUENCE));
  lines.forEach((raw, i) => {
    const line = trimmed[i];
    if (i < headerEnd) {
      if (line.startsWith(MEDIA_SEQUENCE)) {
        out.push(`${MEDIA_SEQUENCE}${sequence + first}`);
        if (live != null && !headerHasLive) out.push(`${LIVE_SEQUENCE}${live}`);
        return;
      }
      if (line.startsWith(LIVE_SEQUENCE)) {
        if (live != null) out.push(`${LIVE_SEQUENCE}${live}`);
        return;
      }
      if (line.startsWith(ELAPSED)) {
        const elapsed = parseFloat(line.slice(ELAPSED.length));
        out.push(Number.isFinite(elapsed) ? `${ELAPSED}${Number((elapsed + seconds).toFixed(3))}` : raw);
        return;
      }
      if (line.startsWith(DISCONTINUITY_SEQUENCE)) {
        const value = Number(line.slice(DISCONTINUITY_SEQUENCE.length));
        out.push(Number.isInteger(value) ? `${DISCONTINUITY_SEQUENCE}${value + discontinuities}` : raw);
        return;
      }
      if (line.startsWith("#EXT-X-START:") || isAdDaterange(line) || (line.startsWith("#EXT-X-MAP:") && (i !== lastMap || keptMap))) return;
      out.push(raw);
      return;
    }
    if (i < keepFrom) {
      // the dropped segments: their DATERANGE lines that are not the ad's stay, and the EXT-X-MAP of the first kept
      // segment when it has none of its own
      if ((line.startsWith(DATERANGE) && !isAdDaterange(line)) || (i === lastMap && !keptMap)) out.push(raw);
      return;
    }
    if (i < firstUri && (isDiscontinuity(line) || line.startsWith(LIVE_SEQUENCE))) return;
    out.push(raw);
  });

  return {
    text: out.join("\n"),
    dropped: first,
    seconds: Number(seconds.toFixed(3)),
    held: segments.slice(0, first).flatMap((segment, index) => (ads.has(index) ? [trimmed[segment.uri]] : [])),
    mark: resume || mark,
  };
}

// The live number of segment `first`: from the EXT-X-TWITCH-LIVE-SEQUENCE line in force at it (the tag numbers the
// segment whose URI comes next, the header's the first segment; the segments after it count one each but ad segments,
// which take no live number, B-060), else from the next one after it. null without the tag.
function liveNumber(trimmed: string[], segments: SegmentLines[], first: number, ads: Set<number>): number | null {
  const owner = (line: number) => segments.findIndex((segment) => segment.uri > line);
  let before: { value: number; owner: number } | null = null;
  let after: { value: number; owner: number } | null = null;
  trimmed.forEach((line, i) => {
    if (!line.startsWith(LIVE_SEQUENCE)) return;
    const value = Number(line.slice(LIVE_SEQUENCE.length));
    if (!Number.isInteger(value)) return;
    const index = owner(i);
    if (index < 0) return;
    if (index <= first) before = { value, owner: index };
    else after ??= { value, owner: index };
  });
  const found = before as { value: number; owner: number } | null;
  if (found) {
    let live = found.value;
    for (let index = found.owner; index < first; index++) if (!ads.has(index)) live++;
    return live;
  }
  const next = after as { value: number; owner: number } | null;
  return next ? next.value - (next.owner - first) : null;
}
