// F-45 (T-851): after a break, a player whose playhead moves while its decoder gives no frames is paused and played,
// then reloaded.
//
// The behavior of the reference script (post-break wedge recovery, from GosuDRM/TTV-AB's _checkPostBreakWedge;
// hidden pages left out), reimplemented, no code copied (docs/research.md). The audio clock keeps the
// playhead moving when the video decoder stopped at the splice from the backup to the main stream, so a check on the
// playhead alone does not see it; the decoded frame count does.
//
// From the end of a break, for EVALUATIONS ticks in which the playhead moved over MOVED_S (a <video> that plays, with
// a picture, readyState 2 or more, in a visible tab or in picture-in-picture): FLAT_FRAMES or fewer frames decoded in
// one is evidence; EVIDENCE of them in a row act: the first time pause and play, the next time a reload (none within
// RECENT_RELOAD_MS of another one). HEALTHY ticks in a row with HEALTHY_FRAMES or more frames end the watch. A frame
// count that goes back (a new media element) starts over. Offline (navigator.onLine false), the evidence is dropped
// and no action is spent on requests that cannot succeed (the reference script's offline guard).
type Timers = { setInterval(run: () => void, ms: number): unknown };
export type WedgeVideo = {
  currentTime: number;
  paused?: boolean;
  ended?: boolean;
  readyState?: number;
  videoWidth?: number;
  getVideoPlaybackQuality?: () => { totalVideoFrames: number };
};
type PageDocument = { visibilityState?: string; pictureInPictureElement?: unknown };

export const TICK_MS = 600;
export const EVALUATIONS = 40;
export const MOVED_S = 0.3;
export const FLAT_FRAMES = 1;
export const HEALTHY_FRAMES = 5;
export const EVIDENCE = 6;
export const HEALTHY = 3;
export const RECENT_RELOAD_MS = 15_000;

export type WedgeActions = {
  // the Twitch player's pause and play, true when it found the player
  pausePlay(): boolean;
  // the Twitch player's reload, true when it found the player
  reload(): boolean;
  // when Purple last reloaded the player (ms), 0 when never
  lastReloadAt(): number;
};

// Watches the player's <video> (`video`). `acted`: "pausePlay" or "reload", after the action. `breakState` takes the
// page's break state (F-30). null without timers.
export function installPostBreakWedge(
  deps: { document?: PageDocument; timers?: Partial<Timers>; now?: () => number; offline?: () => boolean },
  video: () => WedgeVideo | null | undefined,
  enabled: () => boolean,
  actions: WedgeActions,
  acted: (action: "pausePlay" | "reload") => void,
): { breakState(blocking: boolean): void } | null {
  const timers = deps.timers;
  if (typeof timers?.setInterval !== "function") return null;
  const now = deps.now ?? (() => Date.now());
  let blocking = false;
  let remaining = 0;
  let lastTime = -1;
  let lastFrames = -1;
  let evidence = 0;
  let healthy = 0;
  let done = 0;
  const unset = () => {
    lastTime = -1;
    lastFrames = -1;
  };
  const act = (action: "pausePlay" | "reload") => {
    let ran = false;
    try {
      ran = (action === "reload" ? actions.reload() : actions.pausePlay()) === true;
    } catch {
      ran = false;
    }
    if (!ran) return;
    try {
      acted(action);
    } catch {
      // the log is not worth the recovery
    }
  };
  // called on its object: the window's setInterval throws when called on another `this`
  timers.setInterval(() => {
    try {
      if (blocking || remaining <= 0 || !enabled()) return;
      const doc = deps.document;
      // a hidden page decodes no video (Chrome turns off the video track of a hidden page's media): no baseline
      if (doc?.visibilityState === "hidden" && !doc.pictureInPictureElement) return unset();
      const v = video();
      if (!v || v.ended || v.paused || !(Number(v.videoWidth) > 0) || (v.readyState ?? 0) < 2 || typeof v.getVideoPlaybackQuality !== "function") return;
      const frames = Number(v.getVideoPlaybackQuality().totalVideoFrames);
      if (!Number.isFinite(frames) || frames < 0) return;
      const time = Number(v.currentTime);
      const [prevTime, prevFrames] = [lastTime, lastFrames];
      lastTime = time;
      lastFrames = frames;
      if (prevTime < 0 || prevFrames < 0 || !(time > prevTime + MOVED_S)) return;
      remaining--;
      const decoded = frames - prevFrames;
      if (decoded < 0) {
        evidence = 0;
        healthy = 0;
      } else if (decoded >= HEALTHY_FRAMES) {
        evidence = 0;
        if (++healthy >= HEALTHY) remaining = 0;
      } else if (decoded <= FLAT_FRAMES) {
        healthy = 0;
        if (++evidence < EVIDENCE) return;
        evidence = 0;
        if (deps.offline?.() === true) return;
        done++;
        if (done >= 2) {
          remaining = 0;
          const last = actions.lastReloadAt();
          if (!last || now() - last >= RECENT_RELOAD_MS) act("reload");
        } else act("pausePlay");
      } else healthy = 0;
    } catch {
      // a <video> going away: the next tick reads it again
      unset();
    }
  }, TICK_MS);
  return {
    breakState(now_: boolean) {
      if (blocking && !now_) {
        remaining = EVALUATIONS;
        unset();
        evidence = 0;
        healthy = 0;
        done = 0;
      }
      if (now_) remaining = 0;
      blocking = now_;
    },
  };
}
