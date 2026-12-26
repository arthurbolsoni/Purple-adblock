// F-65 (T-881, #114): an EXT-X-DISCONTINUITY where the player goes on in another flow of the stream (another token's
// playlist, the page's after a break) that numbers the live segments differently. The player asks for the number after
// its last one; when that number is a live segment it has already, it puts the segment where it was and declares every
// picture after it 2 s long: Firefox shows them so and its picture falls behind the sound, Chromium does not. With the
// mark before it the player starts a new timeline there and both stay in step, with no pause and play
// (docs/findings/2026-12-26-desync-after-home-backups.md).
// What the player has is told by the segments it downloads, not by the playlists it was given: the flow can change at
// every playlist, and the segments of one can be left out before the player asks for them.

import { detectAds } from "./ad-detector";
import { readSegments, resolveUri } from "./m3u8";
import { liveBase, mediaSequence } from "./sequence";

type Listed = { number: number; url: string; line: number }; // `line`: the first of the segment's own lines
// `ahead`: how far the numbers run ahead of the live ones; null without EXT-X-TWITCH-LIVE-SEQUENCE or with ad segments
type Listing = { segments: Listed[]; ahead: number | null };

const DISCONTINUITY = "#EXT-X-DISCONTINUITY";
const PREFETCH = "#EXT-X-TWITCH-PREFETCH:";
// playlists the player can still ask segments of: a poll a second in a break, 2 s segments
const KEPT = 6;

function read(text: string, url: string): Listing {
  const lines = text.split("\n");
  const first = mediaSequence(lines);
  if (first == null) return { segments: [], ahead: null };
  const own = readSegments(lines);
  const segments = own.map((segment, index) => {
    let line = segment.extinf >= 0 ? segment.extinf : segment.uri;
    if (lines[line - 1]?.trim().startsWith("#EXT-X-PROGRAM-DATE-TIME:")) line--;
    return { number: first + index, url: resolveUri(lines[segment.uri].trim(), url), line };
  });
  lines.forEach((raw, line) => {
    if (raw.trim().startsWith(PREFETCH)) segments.push({ number: first + segments.length, url: resolveUri(raw.trim().slice(PREFETCH.length), url), line });
  });
  const live = detectAds(text).adSegments.length ? null : liveBase(lines, own.length, []);
  return { segments, ahead: live == null ? null : first - live };
}

export class StitchMarks {
  private last: { number: number; ahead: number | null } | null = null; // the last segment the player downloaded
  private listings: Listing[] = []; // the last playlists given to it, the newest first

  given(text: string, url: string) {
    this.listings = [read(text, url), ...this.listings].slice(0, KEPT);
  }

  // The same file has one URL in every flow: under the number after the player's last one when a playlist lists it there
  downloaded(url: string) {
    for (const { segments, ahead } of this.listings) {
      const listed = segments.filter((segment) => segment.url === url);
      const segment = listed.find(({ number }) => !this.last || number > this.last.number) ?? listed[0];
      if (!segment) continue;
      this.last = { number: segment.number, ahead };
      return;
    }
  }

  // The player starts over: it has nothing until it downloads again
  restarted() {
    this.last = null;
  }

  // `text` with the mark before the first segment past the player's last one, when that is not the live segment after
  // it; `again`: how many live segments it gets again (below 0: how many it goes past). null: nothing to mark
  mark(text: string, url: string): { text: string; again: number } | null {
    if (this.last?.ahead == null) return null;
    const { number, ahead } = this.last;
    const listing = read(text, url);
    if (listing.ahead == null || listing.ahead === ahead) return null;
    const next = listing.segments.find((segment) => segment.number > number);
    const again = next ? number - ahead + 1 - (next.number - listing.ahead) : 0;
    if (!next || !again) return null;
    const lines = text.split("\n");
    if (lines[next.line - 1]?.trim() !== DISCONTINUITY) lines.splice(next.line, 0, DISCONTINUITY);
    return { text: lines.join("\n"), again };
  }
}
