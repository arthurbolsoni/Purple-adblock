// F-33 (T-839, #113, #114): the page's <video> stuck at a hole in its buffer is moved past it.
//
// An ad segment no backup replaced reaches the player as the blank segment (F-14), which holds no media. On a TS
// channel in Firefox 161 the next segment's video covered the hole and its audio did not: the media element's
// buffered ranges (where both tracks have media) had a hole of 2 to 4 s, the playhead stood at its start for 15 to
// 18 s with 16 s of media buffered after it, until the Twitch player sought ahead on its own (soak of 2026-11-27,
// docs/findings/2026-11-27-audio-hole-after-blank.md). The player appends in order, so a hole behind media it has
// appended is not filled later. Here, every TICK_MS, a <video> that plays (not paused, seeking or ended) and whose
// time has not moved for STUCK_MS is moved to the start of the next buffered range, when the playhead is at the end
// of a range (or in a hole) and the next range starts within MAX_GAP_S and holds MIN_AHEAD_S or more.
type Ranges = { length: number; start(index: number): number; end(index: number): number };
type Timers = { setInterval(run: () => void, ms: number): unknown };
type Video = { currentTime: number; paused?: boolean; seeking?: boolean; ended?: boolean; buffered?: Ranges };

export const TICK_MS = 500;
export const STUCK_MS = 1000;
// the longest hole moved over: a whole break of blank segments (#113: the player loaded until the break ended)
export const MAX_GAP_S = 180;
// a next range shorter than this is not media to play (a few ms of an old timeline left after a restart)
export const MIN_AHEAD_S = 0.5;
// past the next range's start, so the playhead lands inside it
export const NUDGE_S = 0.05;
// how close to a range's end the playhead counts as at its end
const EDGE_S = 0.3;
// a time that moved less than this is still
const MOVED_S = 0.01;

// The time to move a stuck playhead to, or null when it has media ahead in its range or no range to go to.
export function gapTarget(buffered: Ranges, time: number): number | null {
  if (!buffered || !Number.isFinite(time)) return null;
  let next = -1;
  for (let i = 0; i < buffered.length; i++) {
    const start = buffered.start(i);
    const end = buffered.end(i);
    if (time < start) {
      next = i;
      break;
    }
    if (time <= end + EDGE_S) {
      if (end - time > EDGE_S) return null;
      next = i + 1;
      break;
    }
  }
  if (next < 0 || next >= buffered.length) return null;
  const start = buffered.start(next);
  if (start - time > MAX_GAP_S || buffered.end(next) - start < MIN_AHEAD_S) return null;
  return start + NUDGE_S;
}

// Watches the page's <video> elements. `jumped`: the seconds moved over and the <video>, told before the move (the
// diagnostic log reads which track the hole is in). Returns false without timers or a document.
export function installGapJump(
  deps: { document?: { querySelectorAll(selector: string): ArrayLike<any> }; timers?: Partial<Timers> },
  enabled: () => boolean,
  jumped: (seconds: number, video: any) => void,
): boolean {
  const timers = deps.timers;
  if (typeof timers?.setInterval !== "function" || !deps.document) return false;
  const still = new WeakMap<object, { time: number; ticks: number }>();
  // called on its object: the window's setInterval throws when called on another `this`
  timers.setInterval(() => {
    let videos: Video[];
    try {
      videos = Array.from(deps.document!.querySelectorAll("video"));
    } catch {
      return;
    }
    for (const video of videos) {
      try {
        const time = Number(video.currentTime);
        const seen = still.get(video);
        if (!enabled() || video.paused || video.seeking || video.ended || !seen || Math.abs(time - seen.time) > MOVED_S) {
          still.set(video, { time, ticks: 0 });
          continue;
        }
        seen.ticks++;
        if (seen.ticks * TICK_MS < STUCK_MS) continue;
        const target = gapTarget(video.buffered as Ranges, time);
        still.set(video, { time: target ?? time, ticks: 0 });
        if (target == null) continue;
        try {
          jumped(target - time, video);
        } catch {
          // the log is not worth the move
        }
        video.currentTime = target;
      } catch {
        // a <video> without media, or one going away: the next tick reads it again
        still.delete(video);
      }
    }
  }, TICK_MS);
  return true;
}
