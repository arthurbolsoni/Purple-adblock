// F-55 (T-856): the player's saved settings and its sound kept across Purple's reload (mute-restore.ts)
import { describe, expect, test } from "bun:test";
import { BACKSTOP_MS, RELOAD_PAUSE_MS, RESTORE_MS, SAVED_KEYS, createMuteRestore, viewerMuted } from "../../../src/page/mute-restore";

// timers run by hand, a document that dispatches to its capture listeners, a storage
const page = (saved: Record<string, string> = {}) => {
  let clock = 0;
  const timers: { at: number; run: () => void }[] = [];
  const listeners = new Map<string, Set<(event: any) => void>>();
  const stored = new Map(Object.entries(saved));
  return {
    document: {
      addEventListener: (type: string, listener: (event: any) => void) => (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener),
      removeEventListener: (type: string, listener: (event: any) => void) => listeners.get(type)?.delete(listener),
    },
    timers: { setTimeout: (run: () => void, ms: number) => timers.push({ at: clock + ms, run }) },
    storage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) },
    stored,
    now: () => clock,
    advance(ms: number) {
      clock += ms;
      for (const timer of timers.filter((t) => t.at <= clock).sort((a, b) => a.at - b.at)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
    },
    dispatch: (type: string, tagName = "VIDEO") => [...(listeners.get(type) ?? [])].forEach((listener) => listener({ target: { tagName } })),
    listening: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
  };
};

const setup = (o: { saved?: Record<string, string>; enabled?: boolean; activated?: boolean; state?: { state?: unknown; paused?: unknown } } = {}) => {
  const p = page(o.saved);
  const video = { muted: false };
  const restored: string[] = [];
  const restore = createMuteRestore({ ...p, activated: () => o.activated ?? true, playerState: () => o.state ?? null }, () => video, () => o.enabled ?? true, (how) => restored.push(how));
  return { p, video, restored, restore };
};

describe("createMuteRestore", () => {
  test("viewerMuted: Twitch's saved {\"default\":true}", () => {
    expect(viewerMuted('{"default":true}')).toBe(true);
    expect([viewerMuted('{"default":false}'), viewerMuted(null), viewerMuted("")]).toEqual([false, false, false]);
  });

  test(`muted by the player after the reload: the saved keys written back and the sound on at ${RESTORE_MS} ms`, () => {
    const saved = { "video-quality": '{"default":"auto"}', "video-muted": '{"default":false}', volume: "0.5", lowLatencyModeEnabled: "true", persistenceEnabled: "false" };
    const { p, video, restored, restore } = setup({ saved });
    restore.beforeReload();
    video.muted = true;
    p.stored.set("video-muted", '{"default":true}');
    p.stored.set("volume", "0");
    p.advance(RESTORE_MS - 1);
    expect(video.muted).toBe(true);
    p.advance(1);
    expect(video.muted).toBe(false);
    expect(Object.fromEntries(SAVED_KEYS.map((key) => [key, p.stored.get(key)]))).toEqual(saved);
    expect(restored).toEqual(["restore"]);
  });

  test("muted again before the backstop, the viewer not pausing: on again at the backstop; a pause in the first 2 s does not count", () => {
    const { p, video, restored, restore } = setup();
    restore.beforeReload();
    p.advance(RELOAD_PAUSE_MS - 1);
    p.dispatch("pause");
    p.advance(RESTORE_MS);
    video.muted = true;
    p.advance(BACKSTOP_MS);
    expect(video.muted).toBe(false);
    expect(restored).toEqual(["backstop"]);
    expect(p.listening()).toBe(0);
  });

  test("a pause while Twitch's player buffers and does not say paused is its own (T-858, the reference script): backstop", () => {
    const { p, video, restored, restore } = setup({ state: { state: "Buffering", paused: false } });
    restore.beforeReload();
    p.advance(RESTORE_MS);
    p.dispatch("pause");
    video.muted = true;
    p.advance(BACKSTOP_MS);
    expect(video.muted).toBe(false);
    expect(restored).toEqual(["backstop"]);
  });

  test("the viewer paused after the reload: no backstop", () => {
    const { p, video, restored, restore } = setup();
    restore.beforeReload();
    p.advance(RESTORE_MS);
    p.dispatch("pause");
    video.muted = true;
    p.advance(BACKSTOP_MS);
    expect(video.muted).toBe(true);
    expect(restored).toEqual([]);
  });

  test("the viewer had muted (video-muted saved as true): the mute stays; the keys still go back", () => {
    const { p, video, restored, restore } = setup({ saved: { "video-muted": '{"default":true}' } });
    video.muted = true;
    restore.beforeReload();
    p.stored.set("video-muted", '{"default":false}');
    p.advance(BACKSTOP_MS);
    expect(video.muted).toBe(true);
    expect(p.stored.get("video-muted")).toBe('{"default":true}');
    expect(restored).toEqual([]);
  });

  test("a page the viewer never interacted with, or the setting off: no unmute", () => {
    const quiet = setup({ activated: false });
    quiet.restore.beforeReload();
    quiet.video.muted = true;
    quiet.p.advance(BACKSTOP_MS);
    expect(quiet.video.muted).toBe(true);

    const off = setup({ enabled: false, saved: { volume: "0.5" } });
    off.restore.beforeReload();
    off.video.muted = true;
    off.p.stored.set("volume", "0");
    off.p.advance(BACKSTOP_MS);
    expect(off.video.muted).toBe(true);
    expect(off.p.stored.get("volume")).toBe("0");
    expect(off.p.listening()).toBe(0);
  });
});
