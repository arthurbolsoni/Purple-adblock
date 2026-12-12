//this line gonna import the content from compile worker as string
//@ts-expect-error
import txt from "../dist/app.worker.js?raw";
import { createFetchHook } from "./page/fetch-hook";
import { runGqlRequest } from "./page/gql-bridge";
import { installXhrHook } from "./page/xhr-hook";
import { installBufferRemovalWidening } from "./page/buffer-removal";
import { installGapJump } from "./page/gap-jump";
import { createPlayerVideo, pausePlayTwitchPlayer, reloadTwitchPlayer, twitchPlayerState } from "./page/player-reload";
import { installStuckRestart } from "./page/stuck-restart";
import { installDecoderNudge } from "./page/decoder-nudge";
import { installPostBreakWedge } from "./page/post-break-wedge";
import { createDriftCatchUp } from "./page/drift-catch-up";
import { isVodAdRequest } from "./page/vod-ads";
import { installAdOverlayHiding } from "./page/ad-overlays";
import { maskAsNative } from "./page/mask-native";
import { createMuteRestore } from "./page/mute-restore";
import { createPlayResume } from "./page/play-resume";
import { buildsOn, guardWorker } from "./page/worker-guard";
import { WorkerRegistry } from "./page/worker-registry";
import { AdState } from "./page/ad-state";
import { Diagnostics, WHITELIST_MS } from "./page/diagnostics";
import { createKeptSessions } from "./page/kept-sessions";

declare global {
  var request: any;
  // F-17: the worker's debug events, created only with `debug` on
  var __purple: { events: any[] } | undefined;
}

const EVENT_LIMIT = 500;
// the `debug` setting, from the content script's setSettings (the userscript has no settings: off)
let debug = false;
const logger = (...args: any[]) => debug && console.log("[Purple]:", ...args);
// F-04: answer edge.ads.twitch.tv in the page (default on, so the userscript blocks too)
let blockCsai = true;
// F-12: the page's PlaybackAccessToken asks for popout (default on, so the userscript does it too)
let forcePopoutToken = true;
// F-63: logged out, the page's PlaybackAccessToken asks for embed without the device id (default on, so the userscript
// does it too)
let embedPageToken = true;
// F-64: logged in too (default on)
let embedPageTokenLoggedIn = true;
// F-29: removals from a SourceBuffer with both tracks leave nothing outside the buffered range (default on, so the
// userscript does it too)
let widenBufferRemovals = true;
// F-33: the page's <video> stuck at a hole in its buffer is moved past it (default on, so the userscript does it too)
let jumpBufferGaps = true;
// F-36: the page's player that holds media ahead and does not play it is paused and played (default off: not seen
// ending a frozen load yet, T-841)
let restartStuckPlayer = false;
// F-44 to F-48 (T-851, T-852), the reference script's page recoveries and blocks (default on, so the userscript does
// them too): a stopped decoder nudged around a break, a player without frames after a break paused and played then
// reloaded, the catch-up at 1.1x after a move over a hole or a reload, ad requests answered on video on demand pages, ads
// outside the player hidden
let decoderNudge = true;
let postBreakWedge = true;
let driftCatchUp = true;
let vodAdBlock = true;
let hideAdOverlays = true;
// F-51 (T-853): Purple's page hooks answer toString as native functions (default on, so the userscript does it too)
let maskHooks = true;
// F-55 (T-856): the sound back after Purple's reload when Twitch's player muted itself (default on, so the userscript
// does it too); F-56 (T-857): window.Worker kept as Purple's against a later Twitch worker hook (default on)
let restoreMuteAfterReload = true;
let workerGuard = true;
// F-57, F-58 (T-858): the player played again after Purple's reload and back in a visible tab, and when Twitch pauses
// it in a hidden tab (default on, so the userscript does it too)
let resumePausedPlayer = true;
let backgroundResume = true;
const masked = () => maskHooks;
const csaiBlocked: Record<string, number> = {};
let vodAdsBlocked = 0;
// F-48: when a worker last said its channel is whitelisted (each poll): its ads outside the player stay
let whitelistedAt = 0;

(function () {
  // every worker created through the injector; on a direct channel load the player creates two
  const registry = new WorkerRegistry();
  // F-60 (T-865): the backup sessions kept across a reload (the userscript's from the page's sessionStorage)
  const kept = createKeptSessions({
    storage: (() => {
      try {
        return window.sessionStorage;
      } catch {
        return null;
      }
    })(),
    post: (message) => window.postMessage(message, "*"),
    broadcast: (store) => registry.broadcast({ funcName: "setKeptSessions", value: store }),
    remember: (store) => registry.remember({ funcName: "setKeptSessions", value: store }),
    now: () => Date.now(),
  });
  // F-30 (T-605): the content script hears when the page starts and stops blocking an ad (the icon's badge)
  // F-44 to F-46: the page recoveries hear it too
  const breakListeners: ((blocking: boolean) => void)[] = [];
  const adState = new AdState<object>((blocking) => {
    window.postMessage({ type: "adState", value: blocking }, "*");
    for (const listener of breakListeners) {
      try {
        listener(blocking);
      } catch {
        // one recovery is not worth the others
      }
    }
  });
  // F-44 to F-48: the Twitch player's <video>
  const playerVideo = createPlayerVideo(document);
  // F-45: when Purple last reloaded the player
  let lastReloadAt = 0;
  // F-55 (T-856)
  const pageStorage = (() => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  })();
  const muteRestore = createMuteRestore({ document, timers: window, storage: pageStorage, activated: () => (navigator as any).userActivation?.hasBeenActive !== false, playerState: () => twitchPlayerState() }, playerVideo, () => restoreMuteAfterReload, (how) => {
    logger("Sound back on after the reload:", how);
    recordEvent({ type: "muteRestored", count: 1, why: how, at: Date.now() });
  });
  // F-57, F-58 (T-858)
  const playResume = createPlayResume({ document, timers: window, playerState: () => twitchPlayerState() }, playerVideo, () => resumePausedPlayer, () => backgroundResume, (why, outcome) => {
    logger("Player played again:", why, outcome);
    // a restart line only for a play that left the <video> playing
    if (outcome === "played") diagnostics.pageRecovery(why === "reload" ? "resumeReload" : why === "focus" ? "resumeFocus" : "resumeHidden", 1);
    recordEvent({ type: "playResumed", why, outcome, count: 1, at: Date.now() });
  });
  // E6, F-36, F-45: Purple's pause and play of the player; its pause is not the viewer's (F-57)
  const ownPausePlay = () => {
    playResume.ownPause();
    return pausePlayTwitchPlayer();
  };
  // F-15, F-45, F-54: Purple's reload of the player, F-46's catch-up, F-55's sound and F-57's play after it
  const reloadPlayer = () => {
    try {
      muteRestore.beforeReload();
    } catch {
      // the sound is not worth the reload
    }
    playResume.ownPause();
    const ok = reloadTwitchPlayer();
    if (ok) {
      lastReloadAt = Date.now();
      drift.afterReload();
      playResume.afterReload();
    }
    return ok;
  };
  // F-46 (T-851)
  const drift = createDriftCatchUp(window, playerVideo, () => driftCatchUp, (behind) =>
    recordEvent({ type: "driftCatchUp", count: Number.isFinite(behind) ? Math.round(behind) : 0, at: Date.now() }),
  );
  breakListeners.push((blocking) => drift.breakState(blocking));
  // F-31 (T-606): the diagnostic log's entries, for the content script (with `diagnostics` off nothing is posted)
  const diagnostics = new Diagnostics({ window, document, post: (entries) => window.postMessage({ type: "purpleDiag", entries }, "*") });
  // F-31: what another script replaced before Purple's hooks below
  diagnostics.noteNatives({ worker: window.Worker, fetch: window.fetch, xhr: window.XMLHttpRequest?.prototype?.open });

  // the original worker script, or null when it cannot be downloaded
  const readScript = (url: string): string | null => {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", url, false);
      xhr.send();
      return xhr.status >= 200 && xhr.status < 300 && typeof xhr.responseText === "string" ? xhr.responseText : null;
    } catch {
      return null;
    }
  };

  // F-56: the Worker the page had when Purple ran (its own, or another script's that Purple builds on)
  const pageWorker = window.Worker;
  class WorkerInjector extends Worker {
    private injected = false;
    private started = false;
    // E6: the id of the first player the page created in this worker (its "create" message); the worker dispatches
    // pause and play by it. 1 until a create is seen, as before (the main player's id on twitch.tv).
    // C-13: a player created later in the same worker (the picture-by-picture one) does not take it; once the page
    // deletes that player, the next one it creates does
    playerId = 1;
    private playerCreated = false;
    // what the registry sends to: Purple's messages to its code in this worker
    readonly purple = { postMessage: (message: any) => this.sendFromPurple(message) };

    constructor(url: string | URL, options?: WorkerOptions) {
      logger("init " + url.toString());

      const script = readScript(url.toString());
      if (script === null) {
        super(url, options);
        diagnostics.workerCreated(this, null, url.toString());
        return;
      }

      const newBlobStr = `${txt}
      ${script}`;

      const newBlob = URL.createObjectURL(new Blob([newBlobStr], { type: "text/javascript" }));
      super(newBlob, options);
      this.injected = true;
      diagnostics.workerCreated(this, script, url.toString());

      this.addEventListener("message", (event) => onWorkerMessage(this, event));
    }

    // The page's own messages (the player's RPC). The first one is the player's init: nothing from Purple may reach
    // the worker before it (a setIntegrity sent first killed the player worker on twitch.tv), so the worker joins
    // the registry, and gets the current settings, integrity and quality, only then.
    postMessage(message: any, ...rest: any[]) {
      if (message?.funcName === "create" && message.id != null && !this.playerCreated) {
        this.playerId = message.id;
        this.playerCreated = true;
      }
      if (message?.funcName === "delete" && message.id === this.playerId) this.playerCreated = false;
      super.postMessage(message, ...(rest as [any]));
      if (this.injected && !this.started) {
        this.started = true;
        registry.add(this.purple);
      }
    }

    // Purple's messages; dropped until the player has sent its first one
    sendFromPurple(message: any) {
      if (this.started) super.postMessage(message);
    }

    terminate() {
      registry.remove(this.purple);
      adState.remove(this);
      diagnostics.workerGone(this);
      super.terminate();
    }
  }
  window.Worker = maskAsNative(WorkerInjector, "Worker", masked);
  // F-56 (T-857): a later assignment of window.Worker is judged (worker-guard.ts)
  guardWorker(
    window,
    WorkerInjector,
    pageWorker,
    () => workerGuard,
    (outcome) => {
      logger("window.Worker assigned by another script:", outcome);
      recordEvent({ type: "workerGuard", why: outcome, count: 1, at: Date.now() });
    },
    (fn, name) => maskAsNative(fn, name, masked),
  );

  function integrity() {
    global.request = fetch;
    // T-402: every worker may send its GQL requests through the page (replayed to workers created later)
    registry.broadcast({ funcName: "setGqlBridge", value: true });
    // T-838 (F-31): the calls that reached Purple's fetch and XHR hooks, and how many the last conflict check had seen
    const calls = { fetch: 0, xhr: 0 };
    const checked = { fetch: 0, xhr: 0 };
    const fetchHook = createFetchHook(global.request, {
      onIntegrity: (body) => registry.broadcast({ funcName: "setIntegrity", value: body }),
      onGqlHeaders: (headers) => registry.broadcast({ funcName: "setGqlHeaders", value: headers }),
      forcePopoutToken: () => forcePopoutToken,
      embedPageToken: () => embedPageToken,
      embedPageTokenLoggedIn: () => embedPageTokenLoggedIn,
      blockCsai: () => blockCsai,
      onCsaiBlocked,
      blockAd: blockVodAd,
      onAdBlocked: onVodAdBlocked,
      onCall: () => calls.fetch++,
    });
    global.fetch = maskAsNative(fetchHook, "fetch", masked);
    installXhrHook(XMLHttpRequest, () => blockCsai, onCsaiBlocked, () => calls.xhr++, { block: blockVodAd, onBlocked: onVodAdBlocked });
    maskAsNative(XMLHttpRequest.prototype.open, "open", masked);
    maskAsNative(XMLHttpRequest.prototype.send, "send", masked);
    // F-31: at each load, whether another script has replaced Purple's hooks since. T-838: twitch.tv wraps fetch and
    // XHR open after Purple and calls through to its hooks (Firefox 161, 2026-11-27): a hook replaced counts as kept
    // when calls reached it since the last check (the load before)
    const xhrOpen = XMLHttpRequest.prototype.open;
    const reached = (what: "fetch" | "xhr") => {
      const yes = calls[what] > checked[what];
      checked[what] = calls[what];
      return yes;
    };
    // T-844: at a page's first load no XHR call may have reached the hook yet (the GQL calls before it go by fetch), so
    // a replaced open with no call since is asked once, on an XHR that is never sent (no network), whether it calls
    // through to Purple's hook
    const xhrCallsThrough = () => {
      try {
        XMLHttpRequest.prototype.open.call(new XMLHttpRequest(), "GET", "data:,");
      } catch {
        // a wrapper that throws before calling through is not kept
      }
      return reached("xhr");
    };
    diagnostics.setHooked(() => {
      const fetchReached = reached("fetch");
      const xhrReached = reached("xhr");
      const xhrKept = XMLHttpRequest.prototype.open === xhrOpen || xhrReached || xhrCallsThrough();
      return { worker: buildsOn(window.Worker, WorkerInjector), fetch: window.fetch === fetchHook || fetchReached, xhr: xhrKept };
    });
  }

  // F-47 (T-852): an ad request from a video on demand page (the path read at each request: Twitch is a single page app)
  function blockVodAd(url: string) {
    return vodAdBlock && isVodAdRequest(url, window.location?.pathname ?? "");
  }

  function onVodAdBlocked(url: string) {
    vodAdsBlocked++;
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {}
    logger("VOD ad request blocked:", host, vodAdsBlocked);
    recordEvent({ type: "vodAdBlocked", count: vodAdsBlocked, at: Date.now() });
  }

  // T-301: blocked requests counted per break type (`bp`: preroll, midroll)
  function onCsaiBlocked(url: string) {
    let bp = "other";
    try {
      bp = new URL(url).searchParams.get("bp") || "other";
    } catch {}
    csaiBlocked[bp] = (csaiBlocked[bp] ?? 0) + 1;
    logger("CSAI request blocked:", bp, csaiBlocked);
    // F-31: the roll of the client-side break
    diagnostics.csaiBlocked(bp);
    recordEvent({ type: "csaiBlocked", bp, count: csaiBlocked[bp], at: Date.now() });
  }

  // Requests from one worker are answered to that worker; settings and quality go to every worker.
  function onWorkerMessage(worker: WorkerInjector, event: MessageEvent) {
    switch (event?.data?.type) {
      case "purpleEvent": {
        if (event.data.event?.type === "whitelisted") whitelistedAt = Date.now();
        recordEvent(event.data.event);
        diagnostics.workerEvent(worker, event.data.event);
        break;
      }
      // F-30 (T-605): this worker's main playlist entered or left a break Purple blocks; F-31: and its kind
      case "adState": {
        adState.set(worker, event.data.blocking === true);
        diagnostics.adState(worker, event.data.blocking === true, event.data);
        break;
      }
      case "getSettings": {
        window.postMessage({ type: "getSettings", value: null });
        break;
      }
      // F-60: the worker's backup sessions to keep, for the next page
      case "backupSessions": {
        kept.fromWorker(event.data.channel, event.data.sessions);
        break;
      }
      // T-402 (F-06): a GQL request run with the page's fetch from before Purple's hook, answered to that worker
      case "gqlRequest": {
        runGqlRequest(global.request, event.data).then((answer) => worker.sendFromPurple({ funcName: "gqlResponse", value: answer }));
        break;
      }
      case "PlayerQualityChanged": {
        registry.broadcast({ funcName: "setQuality", value: event.data.arg.name });
        diagnostics.qualityChanged(event.data.arg?.name);
        break;
      }
      case "pause": {
        diagnostics.purpleRestart();
        playResume.ownPause();
        worker.sendFromPurple({ funcName: "pause", args: undefined, id: worker.playerId });
        break;
      }
      case "play": {
        diagnostics.purpleRestart();
        worker.sendFromPurple({ funcName: "play", args: undefined, id: worker.playerId });
        break;
      }
      // T-601 (F-15): reload of the player at the end of a break; the worker pauses and plays if it was not done
      case "reload": {
        diagnostics.purpleRestart();
        worker.sendFromPurple({ funcName: "reloadResult", value: { ok: reloadPlayer() } });
        break;
      }
    }

    switch (event?.data?.arg?.key) {
      case "quality": {
        if (!event.data.arg.value.name) break;
        logger("Changed quality by player: " + event.data.arg.value.name);
        registry.broadcast({ funcName: "setQuality", value: event.data.arg.value.name });
        diagnostics.qualityChanged(event.data.arg.value.name);
        break;
      }
      case "state": {
        worker.sendFromPurple({ funcName: event.data.arg.value });
        break;
      }
    }
  }

  function recordEvent(purpleEvent: any) {
    if (!debug || !window.__purple) return;
    const events = window.__purple.events;
    events.push(purpleEvent);
    if (events.length > EVENT_LIMIT) events.splice(0, events.length - EVENT_LIMIT);
  }

  // installed when the bundle loads: settings and an /integrity response that come before the first worker are
  // kept by the registry and sent to the workers when they are created
  declareEventWindow();
  integrity();
  if (installBufferRemovalWidening(window, () => widenBufferRemovals)) {
    maskAsNative(window.MediaSource?.prototype?.addSourceBuffer, "addSourceBuffer", masked);
    maskAsNative(window.SourceBuffer?.prototype?.remove, "remove", masked);
  }
  installGapJump({ document, timers: window }, () => jumpBufferGaps, (seconds, video) => {
    diagnostics.gapJumped(seconds, video);
    // F-46: the catch-up after a move over a hole, outside a break (the reference script's buffer-gap seek outside a
    // break)
    if (video === playerVideo()) setTimeout(() => drift.start(video), 0);
  });
  // F-44 (T-851)
  const nudge = installDecoderNudge({ timers: window }, playerVideo, () => decoderNudge, (from, to) => {
    diagnostics.pageRecovery("decoderNudge", to - from);
    recordEvent({ type: "decoderNudge", count: Math.round(to - from), at: Date.now() });
  });
  if (nudge) breakListeners.push((blocking) => nudge.breakState(blocking));
  // F-45 (T-851)
  const wedge = installPostBreakWedge(
    { document, timers: window, offline: () => navigator.onLine === false },
    playerVideo,
    () => postBreakWedge,
    { pausePlay: () => ownPausePlay(), reload: () => reloadPlayer(), lastReloadAt: () => lastReloadAt },
    (action) => {
      diagnostics.pageRecovery(action === "reload" ? "wedgeReload" : "wedge", 1);
      recordEvent({ type: action === "reload" ? "wedgeReload" : "wedge", count: 1, at: Date.now() });
    },
  );
  if (wedge) breakListeners.push((blocking) => wedge.breakState(blocking));
  // F-48 (T-852)
  installAdOverlayHiding({ document, timers: window }, playerVideo, () => hideAdOverlays && Date.now() - whitelistedAt > WHITELIST_MS, (found) => {
    logger("Ad outside the player hidden:", found.sda, found.videos.length);
    recordEvent({ type: "adOverlayHidden", count: found.sda + found.videos.length, at: Date.now() });
  });
  installStuckRestart(
    { document, timers: window },
    () => restartStuckPlayer,
    () => ownPausePlay(),
    (seconds, ahead) => {
      diagnostics.stuckRestarted(seconds, ahead);
      recordEvent({ type: "stuckRestart", count: Math.round(seconds), at: Date.now() });
    },
  );
  playResume.install();
  diagnostics.install();

  function declareEventWindow() {
    //Event listener from window and extension.
    window.addEventListener("message", (event) => {
      // F-60: the sessions the content script kept, at the load
      if (event.data?.type === "keptSessions") kept.fromExtension(event.data.value);
      if (event.data?.type === "setSettings") {
        kept.setEnabled(event.data.value?.keepBackupSessions !== false);
        debug = event.data.value?.debug === true;
        blockCsai = event.data.value?.blockCsai !== false;
        forcePopoutToken = event.data.value?.forcePopoutToken !== false;
        embedPageToken = event.data.value?.embedPageToken !== false;
        embedPageTokenLoggedIn = event.data.value?.embedPageTokenLoggedIn !== false;
        widenBufferRemovals = event.data.value?.widenBufferRemovals !== false;
        jumpBufferGaps = event.data.value?.jumpBufferGaps !== false;
        restartStuckPlayer = event.data.value?.restartStuckPlayer === true;
        decoderNudge = event.data.value?.decoderNudge !== false;
        postBreakWedge = event.data.value?.postBreakWedge !== false;
        driftCatchUp = event.data.value?.driftCatchUp !== false;
        vodAdBlock = event.data.value?.vodAdBlock !== false;
        hideAdOverlays = event.data.value?.hideAdOverlays !== false;
        maskHooks = event.data.value?.maskHooks !== false;
        restoreMuteAfterReload = event.data.value?.restoreMuteAfterReload !== false;
        workerGuard = event.data.value?.guardWorker !== false;
        resumePausedPlayer = event.data.value?.resumePausedPlayer !== false;
        backgroundResume = event.data.value?.backgroundResume !== false;
        if (!driftCatchUp) drift.stop();
        if (debug && !window.__purple) window.__purple = { events: [] };
        // F-31: `diagnostics` (default on) and the whitelist, whose channels' ads are expected
        diagnostics.setSettings(event.data.value);
        //send settings to every worker
        registry.broadcast({ funcName: "setSettings", value: event.data.value });
      }
    });
  }
})();
