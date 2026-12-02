// F-36 (T-841, #113): the page's <video> that holds media ahead and does not play it is restarted.
//
// In 2 of 42 loads on Firefox 161 (2026-11-27) the player appended the first segments of a load, the Twitch player
// moved the playhead to the buffered start, and no frame was decoded: the <video> was not paused, its buffer grew a
// second a second to 31 s, and the Twitch player moved the playhead 0.1 s every 6 to 7 s. One lasted 40 s, the other
// the 55 s of a preroll, to F-24's restart: the SourceBuffers were emptied, the segments appended again, and frames
// came from the next second (docs/findings/2026-11-27-logged-in-backups.md). Here, every TICK_MS, a <video> that
// plays (not paused or ended, in a visible tab), whose time moved under MOVED_S in STUCK_MS and whose buffered range
// goes AHEAD_S or more past it, gets the Twitch player's pause and play, at most once every REPEAT_MS. The Twitch
// player filling its buffer after a stall holds the playhead 3 to 4 s with up to 6 s ahead, under both limits.
type Ranges = { length: number; start(index: number): number; end(index: number): number };
type Timers = { setInterval(run: () => void, ms: number): unknown };
type Video = { currentTime: number; paused?: boolean; ended?: boolean; buffered?: Ranges };

export const TICK_MS = 500;
export const STUCK_MS = 6000;
export const AHEAD_S = 8;
// the Twitch player's own moves (0.1 s every 6 to 7 s) stay under this in STUCK_MS
export const MOVED_S = 0.5;
export const REPEAT_MS = 15_000;

// seconds of media from `time` to the end of the buffered range that holds it (0 outside every range)
function ahead(buffered: Ranges | undefined, time: number): number {
  if (!buffered) return 0;
  for (let i = 0; i < buffered.length; i++) if (time >= buffered.start(i) - 0.1 && time <= buffered.end(i)) return buffered.end(i) - time;
  return 0;
}

// Watches the page's <video> elements. `restart`: pauses and plays the Twitch player, true when it found it.
// `restarted`: the seconds the playhead stood and the seconds of media ahead, for the diagnostic log. Returns false
// without timers or a document.
export function installStuckRestart(
  deps: { document?: { visibilityState?: string; querySelectorAll(selector: string): ArrayLike<any> }; timers?: Partial<Timers>; now?: () => number },
  enabled: () => boolean,
  restart: (video: any) => boolean,
  restarted: (seconds: number, ahead: number) => void,
): boolean {
  const timers = deps.timers;
  if (typeof timers?.setInterval !== "function" || !deps.document) return false;
  const now = deps.now ?? (() => Date.now());
  // `stood`: ms the playhead was seen still, a tick at a time (timers that stop for seconds add two ticks at most: the
  // page's timers stopped 8 s while the video played, soak of 2026-11-27)
  const watch = new WeakMap<object, { time: number; stood: number; tick: number }>();
  let last = -Infinity;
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
        const seen = watch.get(video);
        const moved = seen ? time - seen.time : Infinity;
        if (!enabled() || video.paused || video.ended || deps.document!.visibilityState === "hidden" || !seen || moved < 0 || moved >= MOVED_S) {
          watch.set(video, { time, stood: 0, tick: now() });
          continue;
        }
        seen.stood += Math.min(now() - seen.tick, 2 * TICK_MS);
        seen.tick = now();
        const stood = seen.stood;
        if (stood < STUCK_MS || now() - last < REPEAT_MS) continue;
        const media = ahead(video.buffered, time);
        if (media < AHEAD_S) continue;
        last = now();
        watch.set(video, { time, stood: 0, tick: now() });
        let found = false;
        try {
          found = restart(video) === true;
        } catch {
          found = false;
        }
        if (found) {
          try {
            restarted(stood / 1000, media);
          } catch {
            // the log is not worth the restart
          }
        }
      } catch {
        // a <video> without media, or one going away: the next tick reads it again
        watch.delete(video);
      }
    }
  }, TICK_MS);
  return true;
}
