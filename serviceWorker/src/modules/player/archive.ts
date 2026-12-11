// F-62 (T-869): a live channel's archive (the VOD Twitch records during the broadcast, status RECORDING) as the
// player's playlist through a break that no backup serves without ads. On 2026-12-10, logged out, the archive's media
// playlist listed no stitched ad on any of 121 channels, including 23 whose live playlist listed a preroll at the same
// moment; it is an EVENT playlist of 10 s segments from the start of the broadcast, its newest segment ends up to 10 s
// behind the live playlist's (median 4 s), and its segments carry the live stream's timestamps: the first video packet minus the
// segment's elapsed time (EXT-X-TWITCH-ELAPSED-SECS plus the EXTINF before it) is the same in both, on 22 of 22 channels,
// TS and fMP4 (docs/findings/2026-12-10-archive-fallback.md).
//
// The player gets the archive's newest segments, numbered after the last number it had. The archive's playlist is
// edited line by line: the segments before the window go with their tags, EXT-X-PLAYLIST-TYPE and EXT-X-ENDLIST go (the
// player reads the result as a live playlist), EXT-X-MEDIA-SEQUENCE and EXT-X-TWITCH-ELAPSED-SECS give the window's
// first segment, URIs are made absolute (the player asks for them from the page playlist's URL), the EXT-X-MAP of the
// window's first segment comes before it. Every other line stays.

import { resolveUri } from "./m3u8";

// the archive's segments the player gets at most past its last number (20 s)
export const ARCHIVE_WINDOW_SEGMENTS = 2;

const SEGMENT_TAGS = ["#EXTINF:", "#EXT-X-PROGRAM-DATE-TIME:", "#EXT-X-DISCONTINUITY", "#EXT-X-BYTERANGE:", "#EXT-X-DATERANGE:", "#EXT-X-KEY:", "#EXT-X-GAP", "#EXT-X-BITRATE:"];
const MEDIA_SEQUENCE = "#EXT-X-MEDIA-SEQUENCE:";
const ELAPSED = "#EXT-X-TWITCH-ELAPSED-SECS:";

type ArchiveSegment = { lines: string[]; uri: string; map: string | null; elapsed: number };

// `text`: the archive's media playlist; `url`: its URL. `base`: the number the archive's first segment (index 0) gets,
// kept through a break; null at the first use: the window's first segment gets `next`. `newest`: the newest number the
// player has, when it already had the archive's numbers: the window then starts past it, so a player one segment behind
// misses none. null without a segment.
export function archiveWindow(text: string, url: string, base: number | null, next: number, newest: number | null = null, size = ARCHIVE_WINDOW_SEGMENTS): { text: string; base: number; newest: number } | null {
  const header: string[] = [];
  const segments: ArchiveSegment[] = [];
  let pending: string[] = [];
  let map: string | null = null;
  let started = false;
  let elapsed = 0;
  let duration = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line === "#EXT-X-ENDLIST") continue;
    if (!line.startsWith("#")) {
      segments.push({ lines: pending, uri: line, map, elapsed });
      elapsed += duration;
      duration = 0;
      pending = [];
      started = true;
      continue;
    }
    if (line.startsWith("#EXT-X-MAP:")) {
      map = line;
      started = true;
      continue;
    }
    if (!started && line.startsWith(ELAPSED)) elapsed = Number(line.slice(ELAPSED.length)) || 0;
    if (line.startsWith("#EXTINF:")) duration = parseFloat(line.slice("#EXTINF:".length)) || 0;
    if (SEGMENT_TAGS.some((tag) => line.startsWith(tag))) started = true;
    (started ? pending : header).push(raw);
  }
  if (!segments.length) return null;

  const last = segments.length - 1;
  let first = Math.max(0, segments.length - size);
  if (base != null && newest != null) first = Math.max(0, Math.min(first, newest + 1 - base));
  const numbering = base ?? next - first;

  const out: string[] = [];
  let sequenceWritten = false;
  for (const raw of header) {
    const line = raw.trim();
    if (line.startsWith("#EXT-X-PLAYLIST-TYPE:")) continue;
    if (line.startsWith(MEDIA_SEQUENCE)) {
      out.push(`${MEDIA_SEQUENCE}${numbering + first}`);
      sequenceWritten = true;
    } else if (line.startsWith(ELAPSED)) out.push(`${ELAPSED}${segments[first].elapsed.toFixed(3)}`);
    else out.push(raw);
  }
  if (!sequenceWritten) out.splice(Math.min(1, out.length), 0, `${MEDIA_SEQUENCE}${numbering + first}`);
  let given: string | null = null;
  for (const segment of segments.slice(first)) {
    if (segment.map && segment.map !== given) {
      out.push(absoluteMap(segment.map, url));
      given = segment.map;
    }
    out.push(...segment.lines, resolveUri(segment.uri, url));
  }
  return { text: out.join("\n") + "\n", base: numbering, newest: numbering + last };
}

const absoluteMap = (line: string, url: string) => line.replace(/URI="([^"]*)"/, (_, uri: string) => `URI="${resolveUri(uri, url)}"`);
