// F-54 (T-855): a break whose playlists leave the player nothing but blank segments for EARLY_RELOAD_POLLS polls in a
// row, while not every backup type had ads, asks the page to reload the player.
//
// The behavior of the reference script (EarlyReloadPollThreshold 3), reimplemented, no code copied (docs/research.md).
// A reload brings a new session for the page's stream and a new numbering, where a backup that was behind the player
// (F-25) or a token that had not answered yet (F-34) can serve. Not when every type had ads at that poll: a new session
// gets its own ad at once (B-065), as the reference script skips it then. Not within RELOAD_SETTLE_MS of another reload
// (the polls right after one are that reload settling). At most one reload per ad of the pod
// (X-TV-TWITCH-AD-POD-LENGTH, 1 when not given) a break.
export const EARLY_RELOAD_POLLS = 3;
export const RELOAD_SETTLE_MS = 3000;

export type EarlyReloadPoll = {
  // the playlist given to the player lists no live segment (every segment answered blank)
  allBlank: boolean;
  // every backup type had ad segments at this poll (or was skipped for having had them, F-10)
  allAds: boolean;
  // ads in the break's pod
  pods: number;
  // polls in a row before a reload; 0 or less: never
  threshold: number;
  // when Purple last asked the page to reload the player (ms), -Infinity when never
  lastReloadAt: number;
  now: number;
};

export class EarlyReload {
  private run = 0;
  private reloads = 0;
  private inBreak = false;

  // one poll of a break that went through the backups; true when the player is to be reloaded now
  poll(p: EarlyReloadPoll): boolean {
    if (!this.inBreak) {
      this.inBreak = true;
      this.run = 0;
      this.reloads = 0;
    }
    if (!p.allBlank) {
      this.run = 0;
      return false;
    }
    this.run++;
    if (!(p.threshold > 0) || p.allAds || this.run < p.threshold) return false;
    if (p.now - p.lastReloadAt < RELOAD_SETTLE_MS) return false;
    if (this.reloads >= Math.max(1, p.pods)) return false;
    this.reloads++;
    this.run = 0;
    return true;
  }

  // a poll of the break that gave the player live segments (a backup, the released playlist)
  fed() {
    this.run = 0;
  }

  breakOver() {
    this.inBreak = false;
    this.run = 0;
  }
}

// the ads in a stitched break's pod: the largest X-TV-TWITCH-AD-POD-LENGTH of its DATERANGE lines, 1 when none
export function podLength(text: string): number {
  let pods = 1;
  for (const match of text.matchAll(/X-TV-TWITCH-AD-POD-LENGTH="?(\d+)/g)) pods = Math.max(pods, Number(match[1]) || 1);
  return pods;
}
