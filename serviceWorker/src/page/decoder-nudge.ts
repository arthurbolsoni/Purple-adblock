// F-44 (T-851): the player's <video> stopped inside media it holds, around a break, is moved 2 s ahead.
//
// The behavior of the reference script (nudgeStuckDecoder), reimplemented, no code copied (docs/research.md).
// The reference script's case, on 2026-12-06: a break served from the 360p backup, whose profile and frame rate differ
// from the stream it is spliced into, left the playhead at 380.4 s inside the buffered range 352.0 to 403.2 at
// readyState 1, still for 18.3 s of a 24.2 s break and after its end. A seek inside the range makes the browser decode
// again from a keyframe; 2 s lands past the next segment boundary. F-33 moves over a hole; this one acts with media
// ahead of the playhead in its own range, where F-33 does not.
//
// Every TICK_MS, while a break is blocked and for AFTER_BREAK_MS after it: a <video> that plays (not paused or
// ended), whose time moved under MOVED_S for STUCK_TICKS ticks, at readyState under 3 (no data for the next frame),
// with AHEAD_S or more of its current range ahead, gets currentTime + NUDGE_S. At most MAX_NUDGES a break.
type Ranges = { length: number; start(index: number): number; end(index: number): number };
type Timers = { setInterval(run: () => void, ms: number): unknown };
export type NudgeVideo = { currentTime: number; paused?: boolean; ended?: boolean; readyState?: number; buffered?: Ranges };

export const TICK_MS = 600;
export const STUCK_TICKS = 3;
export const MOVED_S = 0.2;
export const AHEAD_S = 4;
export const NUDGE_S = 2;
export const MAX_NUDGES = 2;
export const AFTER_BREAK_MS = 20_000;
// how far past the playhead a range's start can be and still hold it
const START_SLACK_S = 0.25;

// The time to move a stopped decoder to, or null: a range that holds the playhead and AHEAD_S or more after it.
export function nudgeTarget(buffered: Ranges | undefined, time: number): number | null {
  if (!buffered || !Number.isFinite(time)) return null;
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= time + START_SLACK_S && buffered.end(i) - time >= AHEAD_S) return time + NUDGE_S;
  }
  return null;
}

// Watches the player's <video> (`video`: the Twitch player's, or null). `nudged`: the times moved from and to, told
// before the move. `breakState` takes the page's break state (F-30). null without timers.
export function installDecoderNudge(
  deps: { timers?: Partial<Timers>; now?: () => number },
  video: () => NudgeVideo | null | undefined,
  enabled: () => boolean,
  nudged: (from: number, to: number) => void,
): { breakState(blocking: boolean): void } | null {
  const timers = deps.timers;
  if (typeof timers?.setInterval !== "function") return null;
  const now = deps.now ?? (() => Date.now());
  let blocking = false;
  let endedAt = -Infinity;
  let nudges = 0;
  let watched: NudgeVideo | null = null;
  let last = -1;
  let ticks = 0;
  const reset = () => {
    last = -1;
    ticks = 0;
  };
  // called on its object: the window's setInterval throws when called on another `this`
  timers.setInterval(() => {
    try {
      const v = video();
      if (v !== watched) {
        watched = v ?? null;
        reset();
      }
      if (!v || !enabled() || (!blocking && now() - endedAt > AFTER_BREAK_MS) || nudges >= MAX_NUDGES) {
        reset();
        return;
      }
      const time = Number(v.currentTime);
      ticks = last >= 0 && time >= last && time <= last + MOVED_S ? ticks + 1 : 0;
      last = time;
      if (ticks < STUCK_TICKS || v.paused || v.ended || !((v.readyState ?? 4) < 3)) return;
      const target = nudgeTarget(v.buffered, time);
      if (target == null) return;
      nudges++;
      reset();
      try {
        nudged(time, target);
      } catch {
        // the log is not worth the move
      }
      v.currentTime = target;
    } catch {
      // a <video> going away: the next tick reads it again
      reset();
    }
  }, TICK_MS);
  return {
    breakState(now_: boolean) {
      if (now_ && !blocking) nudges = 0;
      if (!now_ && blocking) endedAt = now();
      blocking = now_;
    },
  };
}
