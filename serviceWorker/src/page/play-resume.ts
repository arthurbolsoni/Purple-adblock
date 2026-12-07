// F-57, F-58 (T-858): the Twitch player's <video> played again when it was left paused by something other than the
// viewer.
//
// The behavior of the reference script (the 3000 ms post-reload resume and the tab-focus resume, the
// hidden-tab resume guard, issue #255, and the buffering pause), reimplemented, no code copied
// (docs/research.md).
// - F-57, after Purple's reload (`afterReload`): RESUME_MS later, a <video> still paused (not ended) is played unless
//   the viewer paused it after the reload (the reload's own pause comes in its first OWN_PAUSE_MS). The play() right
//   after setSrc runs before the player has its new source and can be dropped.
// - F-57, back to a visible page: a <video> that played when the page went hidden and is paused now is played, and
//   again FOCUS_RETRY_MS later while it stays paused and the viewer has not paused it.
// - F-58, in a hidden page: Twitch pauses the player of a hidden tab at ad time; a pause there cannot come from the
//   player's button. It is played at once and HIDDEN_RETRY_MS later while the page stays hidden; a third pause in the
//   same hidden period is the viewer's (a media key) and is left until the page is visible again; the retries still
//   due from the chain before it are dropped (the reference script leaves them, and they could play over that
//   pause).
// A pause is the viewer's unless it comes OWN_PAUSE_MS or less after Purple's own pause or reload (`ownPause`), or
// PLAY_ECHO_MS or less after Purple's play, or Twitch's player says it is buffering and not paused (it pauses its own
// <video> while it buffers).
// The play goes to the <video>, as the reference script's: Twitch's player (Amazon IVS's core) answers it as a native
// call, a pause of the element at once and a play through its core, which also plays an element paused under a core
// that still plays (the player's own play() does nothing then). In a hidden page the core played only once the page was
// visible again (twitch.tv and the IVS player, 2026-12-07, docs/findings/2026-12-06-reference-port-runs.md).
type Timers = { setTimeout(run: () => void, ms: number): unknown; clearTimeout(id: unknown): void };
type PageDocument = { visibilityState?: string; addEventListener(type: string, listener: (event: any) => void, capture?: boolean): void };
export type ResumeVideo = { paused: boolean; ended?: boolean; isConnected?: boolean; play(): Promise<unknown> | void };
export type PlayerState = { state?: unknown; paused?: unknown } | null | undefined;
export type ResumeWhy = "reload" | "focus" | "hidden";

export const RESUME_MS = 3000;
export const OWN_PAUSE_MS = 2000;
export const PLAY_ECHO_MS = 250;
// the outcome reported is the <video>'s state this long after the play: Twitch's player aborts the play() promise with
// its own pause and plays through its core later. A hidden page runs its timers together (once a second), so the read
// can come right after a retry's play and before the player's answer: then it is read again PLAY_ECHO_MS later (at most
// OUTCOME_READS times)
export const OUTCOME_MS = 1000;
export const OUTCOME_READS = 10;
export const FOCUS_RETRY_MS = [400, 1500];
export const HIDDEN_RETRY_MS = [150, 600, 1800, 4000];
export const HIDDEN_CHAINS = 2;

// Twitch's player paused its own <video> while it buffers (the reference script's isPlayerBufferingPause): a viewer who
// pauses during a stall makes the player say it is paused
export const bufferingPause = (state: PlayerState) => !!state && state.state === "Buffering" && state.paused === false;

export function createPlayResume(
  deps: { document?: PageDocument; timers?: Partial<Timers>; now?: () => number; playerState?: () => PlayerState },
  video: () => ResumeVideo | null | undefined,
  enabled: () => boolean,
  background: () => boolean,
  resumed: (why: ResumeWhy, outcome: "played" | "paused") => void,
) {
  const now = deps.now ?? (() => Date.now());
  const timers = deps.timers;
  let ownAt = -Infinity;
  let playAt = -Infinity;
  let viewerPaused = false;
  let sawHidden = false;
  let wasPlaying = false;
  let chains = 0;
  let hiddenTimers: unknown[] = [];
  let focusTimers: unknown[] = [];

  const hidden = () => deps.document?.visibilityState === "hidden";
  const buffering = () => {
    try {
      return bufferingPause(deps.playerState?.());
    } catch {
      return false;
    }
  };
  const report = (why: ResumeWhy, outcome: "played" | "paused") => {
    try {
      resumed(why, outcome);
    } catch {
      // the log is not worth the playback
    }
  };
  // play(); with `why`, the <video>'s state OUTCOME_MS later is reported (a retry reports nothing)
  const play = (target: ResumeVideo, why?: ResumeWhy) => {
    playAt = now();
    try {
      const result = target.play();
      if (result && typeof (result as Promise<unknown>).then === "function") (result as Promise<unknown>).then(undefined, () => {});
    } catch {
      // a play() that throws leaves the <video> paused, which the outcome reports
    }
    if (why) later(() => outcome(target, why, 1), OUTCOME_MS);
  };
  const outcome = (target: ResumeVideo, why: ResumeWhy, reads: number) => {
    if (now() - playAt < PLAY_ECHO_MS && reads < OUTCOME_READS) {
      later(() => outcome(target, why, reads + 1), PLAY_ECHO_MS);
      return;
    }
    report(why, target.paused && !target.ended ? "paused" : "played");
  };
  const later = (run: () => void, ms: number) => {
    if (typeof timers?.setTimeout !== "function") return undefined;
    return timers.setTimeout(() => {
      try {
        run();
      } catch {
        // a timer that throws stops nothing else
      }
    }, ms);
  };
  const clear = (ids: unknown[]) => {
    for (const id of ids) {
      try {
        timers?.clearTimeout?.(id);
      } catch {}
    }
    return [];
  };
  const stillPaused = (target: ResumeVideo) => target.isConnected !== false && target.paused && !target.ended;

  const onPause = (event: any) => {
    const target = video();
    if (!target || event?.target !== target || now() - ownAt <= OWN_PAUSE_MS || now() - playAt <= PLAY_ECHO_MS) return;
    if (hidden() && background()) {
      if (chains >= HIDDEN_CHAINS) {
        viewerPaused = true;
        hiddenTimers = clear(hiddenTimers);
        return;
      }
      chains++;
      hiddenTimers = clear(hiddenTimers);
      play(target, "hidden");
      for (const ms of HIDDEN_RETRY_MS) {
        hiddenTimers.push(later(() => hidden() && stillPaused(target) && play(target), ms));
      }
      return;
    }
    if (!buffering()) viewerPaused = true;
  };
  const onPlay = (event: any) => {
    if (event?.target && event.target === video()) viewerPaused = false;
  };
  const onVisibility = () => {
    const target = video();
    if (!target) return;
    if (hidden()) {
      sawHidden = true;
      wasPlaying = !target.paused && !target.ended;
      return;
    }
    chains = 0;
    hiddenTimers = clear(hiddenTimers);
    focusTimers = clear(focusTimers);
    if (!enabled() || !sawHidden || !wasPlaying || !stillPaused(target)) return;
    viewerPaused = false;
    play(target, "focus");
    for (const ms of FOCUS_RETRY_MS) {
      focusTimers.push(
        later(() => {
          const current = video();
          if (current && !hidden() && stillPaused(current) && !viewerPaused) play(current);
        }, ms),
      );
    }
  };

  return {
    // false without a document to listen on
    install() {
      const doc = deps.document;
      if (typeof doc?.addEventListener !== "function") return false;
      doc.addEventListener("pause", onPause, true);
      doc.addEventListener("play", onPlay, true);
      doc.addEventListener("visibilitychange", onVisibility);
      return true;
    },
    // Purple pauses or reloads the player (E6, F-15, F-36, F-45, F-54): the pause that follows is not the viewer's
    ownPause() {
      ownAt = now();
    },
    afterReload() {
      ownAt = now();
      viewerPaused = false;
      if (!enabled()) return;
      later(() => {
        const target = video();
        if (target && stillPaused(target) && !viewerPaused) play(target, "reload");
      }, RESUME_MS);
    },
  };
}
