// F-46 (T-851): after Purple moves the playhead over a hole or reloads the player, the player plays at RATE until it
// is within NEAR_S of the end of what it holds.
//
// The behavior of the reference script (startDriftCorrection, 2026-04: after its buffer-gap seek and 3 s after a reload
// when the playhead is over 2 s behind; `DriftCorrectionRate` 1.1), reimplemented, no code copied (docs/research.md). A
// seek over a hole or a reload leaves the player further from the live edge than it was. Every CHECK_MS the rate goes
// back when the buffered end is NEAR_S or less ahead, at the latest after MAX_MS; a break stops it at once.
type Ranges = { length: number; start(index: number): number; end(index: number): number };
type Timers = {
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
};
export type DriftVideo = { currentTime: number; playbackRate: number; buffered?: Ranges; readyState?: number };

export const RATE = 1.1;
export const CHECK_MS = 500;
export const MAX_MS = 30_000;
export const NEAR_S = 1;
// after a reload: the wait for the new playback, and how far behind its buffered end starts the catch-up
export const AFTER_RELOAD_MS = 3000;
export const RELOAD_BEHIND_S = 2;

// seconds from the playhead to the end of the last buffered range (NaN without one)
export function behind(video: DriftVideo): number {
  const buffered = video.buffered;
  if (!buffered || !buffered.length) return NaN;
  return buffered.end(buffered.length - 1) - Number(video.currentTime);
}

// `video`: the player's <video> now (a reload can replace it). `started`: the seconds behind at the start.
export function createDriftCatchUp(
  timers: Partial<Timers> | undefined,
  video: () => DriftVideo | null | undefined,
  enabled: () => boolean,
  started?: (behind: number) => void,
) {
  let check: unknown = null;
  let cap: unknown = null;
  let element: DriftVideo | null = null;
  let previous = 1;
  let blocking = false;

  const stop = () => {
    if (check != null) timers?.clearInterval?.(check);
    if (cap != null) timers?.clearTimeout?.(cap);
    check = cap = null;
    try {
      // another script's rate stays
      if (element && element.playbackRate === RATE) element.playbackRate = previous;
    } catch {
      // an element going away
    }
    element = null;
  };

  const start = (target: DriftVideo | null | undefined): boolean => {
    if (!target || blocking || !enabled() || typeof timers?.setInterval !== "function" || typeof timers.setTimeout !== "function") return false;
    stop();
    try {
      previous = target.playbackRate === RATE ? 1 : target.playbackRate || 1;
      target.playbackRate = RATE;
    } catch {
      return false;
    }
    element = target;
    try {
      started?.(behind(target));
    } catch {
      // the log is not worth the catch-up
    }
    check = timers.setInterval(() => {
      try {
        const current = video() ?? element;
        if (current && current !== element) {
          // a new element: the old one keeps no rate, the new one has its own
          stop();
          return;
        }
        if (current && behind(current) <= NEAR_S) stop();
      } catch {
        stop();
      }
    }, CHECK_MS);
    cap = timers.setTimeout(stop, MAX_MS);
    return true;
  };

  return {
    start,
    stop,
    // after Purple's reload: AFTER_RELOAD_MS later, when the player plays RELOAD_BEHIND_S or more behind its buffer
    afterReload() {
      if (typeof timers?.setTimeout !== "function") return;
      timers.setTimeout(() => {
        try {
          const current = video();
          if (current && (current.readyState ?? 0) >= 3 && behind(current) > RELOAD_BEHIND_S) start(current);
        } catch {
          // nothing to catch up
        }
      }, AFTER_RELOAD_MS);
    },
    breakState(now: boolean) {
      blocking = now;
      if (now) stop();
    },
    get active() {
      return element != null;
    },
  };
}
