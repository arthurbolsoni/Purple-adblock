// F-57, F-58 (T-858): the Twitch player's <video> played again when something other than the viewer left it paused
// (play-resume.ts)
import { describe, expect, test } from "bun:test";
import { FOCUS_RETRY_MS, HIDDEN_CHAINS, HIDDEN_RETRY_MS, OUTCOME_MS, OWN_PAUSE_MS, PLAY_ECHO_MS, RESUME_MS, bufferingPause, createPlayResume } from "../../../src/page/play-resume";

// timers run by hand, a document whose visibility the test sets and that dispatches to its listeners, a <video> whose
// play() dispatches play (or is refused; with `echo`, the player pauses it at once, as Twitch's player answers a play()
// on its <video>)
const page = () => {
  let clock = 0;
  let id = 0;
  const timers: { id: number; at: number; run: () => void }[] = [];
  const listeners = new Map<string, Set<(event: any) => void>>();
  const document = {
    visibilityState: "visible",
    addEventListener: (type: string, listener: (event: any) => void) => (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener),
  };
  const dispatch = (type: string, target?: any) => [...(listeners.get(type) ?? [])].forEach((listener) => listener({ target }));
  const video = {
    paused: false,
    ended: false,
    isConnected: true,
    refuse: false,
    echo: false,
    plays: [] as number[],
    play() {
      video.plays.push(clock);
      if (video.refuse) return Promise.reject(new Error("NotAllowedError"));
      video.paused = false;
      dispatch("play", video);
      if (video.echo) video.pause();
      return Promise.resolve();
    },
    pause() {
      video.paused = true;
      dispatch("pause", video);
    },
  };
  return {
    document,
    video,
    timers: {
      setTimeout: (run: () => void, ms: number) => (timers.push({ id: ++id, at: clock + ms, run }), id),
      clearTimeout: (which: unknown) => {
        const index = timers.findIndex((t) => t.id === which);
        if (index >= 0) timers.splice(index, 1);
      },
    },
    now: () => clock,
    advance(ms: number) {
      const end = clock + ms;
      for (;;) {
        const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.splice(timers.indexOf(next), 1);
        clock = next.at;
        next.run();
      }
      clock = end;
    },
    hide() {
      document.visibilityState = "hidden";
      dispatch("visibilitychange");
    },
    show() {
      document.visibilityState = "visible";
      dispatch("visibilitychange");
    },
    dispatch,
  };
};

const setup = (o: { enabled?: boolean; background?: boolean; state?: { state?: unknown; paused?: unknown } | null } = {}) => {
  const p = page();
  const resumed: string[] = [];
  const resume = createPlayResume({ document: p.document, timers: p.timers, now: p.now, playerState: () => o.state ?? null }, () => p.video, () => o.enabled ?? true, () => o.background ?? true, (why, outcome) => resumed.push(`${why} ${outcome}`));
  expect(resume.install()).toBe(true);
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { p, video: p.video, resumed, resume, flush };
};

describe("bufferingPause", () => {
  test("Twitch's player buffering and not paused; a player that says paused, or another state, is not", () => {
    expect(bufferingPause({ state: "Buffering", paused: false })).toBe(true);
    expect([bufferingPause({ state: "Buffering", paused: true }), bufferingPause({ state: "Playing", paused: false }), bufferingPause({ state: "Buffering" }), bufferingPause(null)]).toEqual([false, false, false, false]);
  });
});

describe("the play", () => {
  test(`a pause up to ${PLAY_ECHO_MS} ms after Purple's play is the player's answer to it, not a new pause`, () => {
    const { p, video } = setup({ enabled: false });
    p.hide();
    video.echo = true;
    video.pause();
    p.advance(HIDDEN_RETRY_MS[HIDDEN_RETRY_MS.length - 1]);
    // one chain: the play at once and every retry, each answered by a pause
    expect(video.plays).toEqual([0, ...HIDDEN_RETRY_MS]);
    video.echo = false;
    p.advance(10_000);
    video.pause();
    expect(video.plays.length).toBe(HIDDEN_RETRY_MS.length + 2);
    expect(video.paused).toBe(false);
  });
});

describe("F-57: after Purple's reload", () => {
  test(`a <video> still paused ${RESUME_MS} ms after the reload is played; the reload's own pause does not count`, async () => {
    const { p, video, resumed, resume, flush } = setup();
    resume.ownPause();
    resume.afterReload();
    p.advance(OWN_PAUSE_MS - 1);
    video.pause();
    p.advance(RESUME_MS - OWN_PAUSE_MS);
    expect(video.plays).toEqual([]);
    p.advance(1);
    expect(video.plays).toEqual([RESUME_MS]);
    expect(resumed).toEqual([]);
    p.advance(OUTCOME_MS);
    expect(resumed).toEqual(["reload played"]);
  });

  test("the viewer paused after the reload's first 2 s: left paused; a buffering pause of Twitch's player is not the viewer's", () => {
    const viewer = setup();
    viewer.resume.afterReload();
    viewer.p.advance(OWN_PAUSE_MS + 1);
    viewer.video.pause();
    viewer.p.advance(RESUME_MS);
    expect(viewer.video.plays).toEqual([]);

    const buffering = setup({ state: { state: "Buffering", paused: false } });
    buffering.resume.afterReload();
    buffering.p.advance(OWN_PAUSE_MS + 1);
    buffering.video.pause();
    buffering.p.advance(RESUME_MS);
    expect(buffering.video.plays).toEqual([RESUME_MS]);

    const saysPaused = setup({ state: { state: "Buffering", paused: true } });
    saysPaused.resume.afterReload();
    saysPaused.p.advance(OWN_PAUSE_MS + 1);
    saysPaused.video.pause();
    saysPaused.p.advance(RESUME_MS);
    expect(saysPaused.video.plays).toEqual([]);
  });

  test("a viewer's pause before the reload does not hold the play after it", () => {
    const { p, video, resume } = setup();
    video.pause();
    p.advance(10_000);
    resume.afterReload();
    p.advance(RESUME_MS);
    expect(video.plays).toEqual([10_000 + RESUME_MS]);
  });

  test("playing, ended, or the setting off: nothing", () => {
    const playing = setup();
    playing.resume.afterReload();
    playing.p.advance(RESUME_MS);
    expect(playing.video.plays).toEqual([]);

    const ended = setup();
    ended.video.paused = true;
    ended.video.ended = true;
    ended.resume.afterReload();
    ended.p.advance(RESUME_MS);
    expect(ended.video.plays).toEqual([]);

    const off = setup({ enabled: false });
    off.video.paused = true;
    off.resume.afterReload();
    off.p.advance(RESUME_MS);
    expect(off.video.plays).toEqual([]);
  });

  test(`the outcome is the <video>'s state ${OUTCOME_MS} ms after the play: a refused play() or the player's answering pause report paused`, async () => {
    const refused = setup();
    refused.video.paused = true;
    refused.video.refuse = true;
    refused.resume.afterReload();
    refused.p.advance(RESUME_MS + OUTCOME_MS);
    await refused.flush();
    expect(refused.resumed).toEqual(["reload paused"]);

    const answered = setup();
    answered.video.paused = true;
    answered.video.echo = true;
    answered.resume.afterReload();
    answered.p.advance(RESUME_MS + OUTCOME_MS);
    expect(answered.resumed).toEqual(["reload paused"]);
  });
});

describe("F-57: back to a visible page", () => {
  test(`played when the page went hidden and paused now: played, again at ${FOCUS_RETRY_MS.join(" and ")} ms while it stays paused`, async () => {
    const { p, video, resumed, flush } = setup({ background: false });
    p.hide();
    video.pause();
    video.refuse = true;
    p.advance(60_000);
    p.show();
    expect(video.plays).toEqual([60_000]);
    p.advance(FOCUS_RETRY_MS[1]);
    expect(video.plays).toEqual([60_000, ...FOCUS_RETRY_MS.map((ms) => 60_000 + ms)]);
    await flush();
    expect(resumed).toEqual(["focus paused"]);
  });

  test("played at once: the retries do nothing; the viewer pausing after the play stops them", () => {
    const played = setup({ background: false });
    played.p.hide();
    played.video.pause();
    played.p.show();
    played.p.advance(FOCUS_RETRY_MS[1]);
    expect(played.video.plays).toEqual([0]);

    const viewer = setup({ background: false });
    viewer.p.hide();
    viewer.video.pause();
    viewer.p.show();
    viewer.p.advance(PLAY_ECHO_MS + 1);
    viewer.video.pause();
    viewer.p.advance(FOCUS_RETRY_MS[1]);
    expect(viewer.video.plays).toEqual([0]);
  });

  test("paused when the page went hidden, a page never seen hidden, or the setting off: nothing", () => {
    const pausedBefore = setup({ background: false });
    pausedBefore.video.pause();
    pausedBefore.p.hide();
    pausedBefore.p.show();
    expect(pausedBefore.video.plays).toEqual([]);

    const neverHidden = setup({ background: false });
    neverHidden.video.pause();
    neverHidden.p.show();
    expect(neverHidden.video.plays).toEqual([]);

    const off = setup({ enabled: false, background: false });
    off.p.hide();
    off.video.pause();
    off.p.show();
    expect(off.video.plays).toEqual([]);
  });
});

describe("F-58: in a hidden page", () => {
  test(`a pause there is played at once and at ${HIDDEN_RETRY_MS.join(", ")} ms while the page stays hidden and the <video> paused`, async () => {
    const { p, video, resumed, flush } = setup();
    p.hide();
    video.refuse = true;
    video.pause();
    expect(video.plays).toEqual([0]);
    p.advance(HIDDEN_RETRY_MS[HIDDEN_RETRY_MS.length - 1]);
    expect(video.plays).toEqual([0, ...HIDDEN_RETRY_MS]);
    await flush();
    expect(resumed).toEqual(["hidden paused"]);
  });

  test(`the outcome is not read right after a play: read again ${PLAY_ECHO_MS} ms later, past the player's answering pause`, () => {
    const { p, video, resumed } = setup({ enabled: false });
    p.hide();
    // a player that answers each play with a pause on its next turn (a hidden page runs its timers together, so a
    // play and the outcome read can share a turn)
    const play = video.play.bind(video);
    video.play = () => {
      video.plays.push(p.now());
      video.paused = false;
      p.timers.setTimeout(() => {
        video.paused = true;
      }, 1);
      return Promise.resolve();
    };
    video.paused = true;
    p.dispatch("pause", video);
    p.advance(OUTCOME_MS - 1);
    // a second pause by the player starts the next chain 1 ms before the first chain's outcome read
    p.dispatch("pause", video);
    expect(video.plays.at(-1)).toBe(OUTCOME_MS - 1);
    p.advance(1);
    expect(resumed).toEqual([]);
    // read again 250 ms later; the second chain's retry at 150 ms makes it wait once more
    p.advance(2 * PLAY_ECHO_MS);
    expect(resumed).toEqual(["hidden paused"]);
    video.play = play;
  });

  test("the retries stop when the page is visible again", () => {
    const { p, video } = setup({ enabled: false });
    p.hide();
    video.refuse = true;
    video.pause();
    p.advance(HIDDEN_RETRY_MS[0]);
    p.show();
    p.advance(10_000);
    expect(video.plays).toEqual([0, HIDDEN_RETRY_MS[0]]);
  });

  test(`pause number ${HIDDEN_CHAINS + 1} in one hidden period is the viewer's; a new hidden period starts again`, () => {
    const { p, video } = setup({ enabled: false });
    p.hide();
    for (let i = 0; i < HIDDEN_CHAINS; i++) {
      video.pause();
      p.advance(5000);
    }
    expect(video.plays.length).toBe(HIDDEN_CHAINS);
    video.pause();
    p.advance(5000);
    expect(video.plays.length).toBe(HIDDEN_CHAINS);
    expect(video.paused).toBe(true);
    // the viewer's pause soon after a chain: that chain's retries do not play over it
    p.show();
    video.play();
    p.hide();
    video.pause();
    p.advance(PLAY_ECHO_MS + 1);
    video.pause();
    p.advance(PLAY_ECHO_MS + 1);
    video.pause();
    const plays = video.plays.length;
    p.advance(5000);
    expect(video.plays.length).toBe(plays);
    expect(video.paused).toBe(true);
    p.show();
    video.play();
    p.hide();
    video.pause();
    expect(video.paused).toBe(false);
  });

  test("the setting off, Purple's own pause, or another <video>: nothing", () => {
    const off = setup({ background: false });
    off.p.hide();
    off.video.pause();
    off.p.advance(5000);
    expect(off.video.plays).toEqual([]);

    const own = setup();
    own.p.hide();
    own.resume.ownPause();
    own.p.advance(OWN_PAUSE_MS);
    own.video.pause();
    own.p.advance(5000);
    expect(own.video.plays).toEqual([]);

    const other = setup();
    other.p.hide();
    other.video.paused = true;
    other.p.dispatch("pause", { tagName: "VIDEO" });
    other.p.advance(5000);
    expect(other.video.plays).toEqual([]);
  });
});
