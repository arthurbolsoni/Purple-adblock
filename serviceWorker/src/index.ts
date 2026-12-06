//this line gonna import the content from compile worker as string
//@ts-expect-error
import txt from "../dist/app.worker.js?raw";
import { createFetchHook } from "./page/fetch-hook";
import { runGqlRequest } from "./page/gql-bridge";
import { installXhrHook } from "./page/xhr-hook";
import { installBufferRemovalWidening } from "./page/buffer-removal";
import { installGapJump } from "./page/gap-jump";
import { pausePlayTwitchPlayer, reloadTwitchPlayer } from "./page/player-reload";
import { installStuckRestart } from "./page/stuck-restart";
import { WorkerRegistry } from "./page/worker-registry";
import { AdState } from "./page/ad-state";
import { Diagnostics } from "./page/diagnostics";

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
// F-29: removals from a SourceBuffer with both tracks leave nothing outside the buffered range (default on, so the
// userscript does it too)
let widenBufferRemovals = true;
// F-33: the page's <video> stuck at a hole in its buffer is moved past it (default on, so the userscript does it too)
let jumpBufferGaps = true;
// F-36: the page's player that holds media ahead and does not play it is paused and played (default off: not seen
// ending a frozen load yet, T-841)
let restartStuckPlayer = false;
const csaiBlocked: Record<string, number> = {};

(function () {
  // every worker created through the injector; on a direct channel load the player creates two
  const registry = new WorkerRegistry();
  // F-30 (T-605): the content script hears when the page starts and stops blocking an ad (the icon's badge)
  const adState = new AdState<object>((blocking) => window.postMessage({ type: "adState", value: blocking }, "*"));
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
  window.Worker = WorkerInjector;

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
      blockCsai: () => blockCsai,
      onCsaiBlocked,
      onCall: () => calls.fetch++,
    });
    global.fetch = fetchHook;
    installXhrHook(XMLHttpRequest, () => blockCsai, onCsaiBlocked, () => calls.xhr++);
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
      return { worker: window.Worker === WorkerInjector, fetch: window.fetch === fetchHook || fetchReached, xhr: xhrKept };
    });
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
        worker.sendFromPurple({ funcName: "reloadResult", value: { ok: reloadTwitchPlayer() } });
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
  installBufferRemovalWidening(window, () => widenBufferRemovals);
  installGapJump({ document, timers: window }, () => jumpBufferGaps, (seconds, video) => diagnostics.gapJumped(seconds, video));
  installStuckRestart(
    { document, timers: window },
    () => restartStuckPlayer,
    () => pausePlayTwitchPlayer(),
    (seconds, ahead) => {
      diagnostics.stuckRestarted(seconds, ahead);
      recordEvent({ type: "stuckRestart", count: Math.round(seconds), at: Date.now() });
    },
  );
  diagnostics.install();

  function declareEventWindow() {
    //Event listener from window and extension.
    window.addEventListener("message", (event) => {
      if (event.data?.type === "setSettings") {
        debug = event.data.value?.debug === true;
        blockCsai = event.data.value?.blockCsai !== false;
        forcePopoutToken = event.data.value?.forcePopoutToken !== false;
        widenBufferRemovals = event.data.value?.widenBufferRemovals !== false;
        jumpBufferGaps = event.data.value?.jumpBufferGaps !== false;
        restartStuckPlayer = event.data.value?.restartStuckPlayer === true;
        if (debug && !window.__purple) window.__purple = { events: [] };
        // F-31: `diagnostics` (default on) and the whitelist, whose channels' ads are expected
        diagnostics.setSettings(event.data.value);
        //send settings to every worker
        registry.broadcast({ funcName: "setSettings", value: event.data.value });
      }
    });
  }
})();
