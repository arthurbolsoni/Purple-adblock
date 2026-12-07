// F-55 (T-856): the player's saved settings and its sound kept across Purple's reload of the player.
//
// The behavior of the reference script (around its reload: the localStorage keys read before and written back 3 s
// after, the unmute then unless the viewer muted, the 5500 ms backstop of issue #200 and RecoverFromSilentMute),
// reimplemented, no code copied (docs/research.md). Twitch's player reads its saved state back about 3 s after a load
// and can come back muted; an unattended viewer comes back to a muted stream. At Purple's reload (`beforeReload`):
// - SAVED_KEYS are read; RESTORE_MS later they are written back as they were, and a muted <video> gets its sound back
//   unless `video-muted` said the viewer muted (Twitch saves {"default":true} when the viewer mutes in its player);
// - BACKSTOP_MS after the reload, a <video> still muted gets its sound back, unless the viewer muted (as above) or
//   paused after the reload's first RELOAD_PAUSE_MS (the reload's own pause comes before; a pause while Twitch's player
//   says it is buffering and not paused is the player's own, the reference script, T-858);
// - never in a page the viewer has not interacted with (`activated`): the browser pauses a video unmuted there.
import { bufferingPause, type PlayerState } from "./play-resume";
type Timers = { setTimeout(run: () => void, ms: number): unknown };
type PageDocument = { addEventListener(type: string, listener: (event: any) => void, capture?: boolean): void; removeEventListener(type: string, listener: (event: any) => void, capture?: boolean): void };
type PageStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
export type MuteVideo = { muted: boolean };

export const SAVED_KEYS = ["video-quality", "video-muted", "volume", "lowLatencyModeEnabled", "persistenceEnabled"];
export const RESTORE_MS = 3000;
export const BACKSTOP_MS = 5500;
export const RELOAD_PAUSE_MS = 2000;

// whether Twitch's saved video-muted says the viewer muted
export const viewerMuted = (saved: string | null | undefined) => typeof saved === "string" && saved.includes('"default":true');

export function createMuteRestore(
  deps: { document?: PageDocument; timers?: Partial<Timers>; storage?: PageStorage | null; now?: () => number; activated?: () => boolean; playerState?: () => PlayerState },
  video: () => MuteVideo | null | undefined,
  enabled: () => boolean,
  restored: (how: "restore" | "backstop") => void,
) {
  const now = deps.now ?? (() => Date.now());
  const activated = () => {
    try {
      return deps.activated?.() !== false;
    } catch {
      return true;
    }
  };
  const unmute = (how: "restore" | "backstop") => {
    const current = video();
    if (!current || !current.muted || !activated()) return;
    current.muted = false;
    try {
      restored(how);
    } catch {
      // the log is not worth the sound
    }
  };
  return {
    beforeReload() {
      const timers = deps.timers;
      if (!enabled() || typeof timers?.setTimeout !== "function") return;
      const storage = deps.storage;
      const saved = new Map<string, string | null>();
      for (const key of SAVED_KEYS) {
        try {
          saved.set(key, storage ? storage.getItem(key) : null);
        } catch {
          saved.set(key, null);
        }
      }
      const muted = viewerMuted(saved.get("video-muted"));
      const reloadAt = now();
      let viewerPaused = false;
      const onPause = (event: any) => {
        if (event?.target?.tagName !== "VIDEO" || now() - reloadAt <= RELOAD_PAUSE_MS) return;
        let playerBuffering = false;
        try {
          playerBuffering = bufferingPause(deps.playerState?.());
        } catch {}
        if (!playerBuffering) viewerPaused = true;
      };
      deps.document?.addEventListener("pause", onPause, true);
      timers.setTimeout(() => {
        for (const [key, value] of saved) {
          try {
            if (value !== null) storage?.setItem(key, value);
          } catch {
            // a storage that refuses: the player keeps what it wrote
          }
        }
        if (!muted) unmute("restore");
      }, RESTORE_MS);
      timers.setTimeout(() => {
        deps.document?.removeEventListener("pause", onPause, true);
        if (!muted && !viewerPaused) unmute("backstop");
      }, BACKSTOP_MS);
    },
  };
}
