// content-script.js runs as a classic script in the extension's isolated world; here it runs on happy-dom
// with a chrome.storage mock. Firefox (MV2) manifest on Firefox 115: versions before 128 ignore the MAIN world
// content script, so the content script adds app/bundle.js to the page itself, without waiting for storage (T-111),
// and answers getSettings (E7). Firefox 128 and later: content-script.firefox.spec.ts.
import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "path";
import { silenceConsole } from "../../serviceWorker/test/harness/console";
import { usePageEnv } from "../../serviceWorker/test/harness/page-env";
const SRC = join(import.meta.dir, "..", "src");

const STORED = { whitelist: ["somechannel"], toggleProxy: true, proxyUrl: "" };
const MANIFEST = await Bun.file(join(SRC, "..", "firefox", "manifest.json")).json();

// storage answers only when the test calls flushStorage()
const env = usePageEnv({ chrome: STORED, manifest: MANIFEST, deferStorage: true });
// happy-dom reports the disabled <script src> load as an error
silenceConsole(["error"]);
const appended: HTMLScriptElement[] = [];
const replies: any[] = [];

beforeAll(async () => {
  Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:115.0) Gecko/20100101 Firefox/115.0", configurable: true });
  const source = await Bun.file(join(SRC, "content-script.js")).text();
  const appendChild = document.head.appendChild.bind(document.head);
  document.head.appendChild = ((node: any) => {
    appended.push(node);
    return appendChild(node);
  }) as any;
  window.addEventListener("message", (event: any) => {
    if (event.data?.type === "setSettings") replies.push(event.data);
  });
  new Function(source)();
});

const getSettings = () => window.postMessage({ type: "getSettings", value: null }, "*");

describe("content script on Firefox 115 (MV2)", () => {
  test("reads the settings from storage, and the kept backup sessions next to them (F-60)", () => {
    expect(env.chrome.getCalls).toEqual([["whitelist", "toggleProxy", "proxyUrl", "debug", "blockCsai", "backupPlayerTypes", "lowQualityFallback", "pinBackupPlayerType", "stripFallback", "forcePopoutToken", "embedPageToken", "embedPageTokenLoggedIn", "reloadAfterAd", "pausePlayDelayMs", "prewarmBackups", "stripAdMarkers", "pausePlayOnBreaks", "prewarmAtLoad", "alignBackupSequence", "alignByLiveSequence", "restartOnSequenceBack", "restartOnRepeat", "skipBackupBehind", "parallelBackupFetch", "awaitPendingTokens", "earlyAdRelease", "liveMarkerBreakEnd", "holdBackupTokens", "anonymousAutoplay", "homeBackups", "recheckHeldBackups", "keepBackupSessions", "breakTokenIntervalMs", "archiveFallback", "archiveRestart", "markStitches", "decoderNudge", "postBreakWedge", "driftCatchUp", "vodAdBlock", "hideAdOverlays", "stripAdSlotMarkers", "scrubAdUrls", "maskHooks", "backupFetchTimeout", "fastAutoplayFirst", "earlyReloadPolls", "restoreMuteAfterReload", "guardWorker", "resumePausedPlayer", "backgroundResume", "restartAfterBlank", "androidBackups", "widenBufferRemovals", "jumpBufferGaps", "restartStuckPlayer", "diagnostics"], ["keptBackupSessions"]]);
  });

  test("injects app/bundle.js before storage answers, and removes the tag once loaded", () => {
    expect(appended).toHaveLength(1);
    const [script] = appended;
    expect(script.src).toBe("chrome-extension://purple-test/app/bundle.js");
    expect(script.isConnected).toBe(true);

    // happy-dom calls on* handlers without `this`; browsers bind it to the element.
    script.onload!.call(script, new Event("load"));
    expect(script.isConnected).toBe(false);
  });

  // the page gets the settings once storage answers (pages without a player: blockCsai, debug, T-301), and a
  // getSettings sent before then is answered too
  test("once storage answers, the settings go to the page, and a getSettings sent before is answered", async () => {
    getSettings();
    await Bun.sleep(10);
    expect(replies).toEqual([]);

    env.chrome.flushStorage();
    await Bun.sleep(10);
    expect(replies).toEqual([{ type: "setSettings", value: STORED }, { type: "setSettings", value: STORED }]);
  });

  test("answers later getSettings messages with the stored settings", async () => {
    getSettings();
    await Bun.sleep(10);
    expect(replies).toEqual([{ type: "setSettings", value: STORED }, { type: "setSettings", value: STORED }, { type: "setSettings", value: STORED }]);
  });

  // F-30 (T-605): the page's ad state goes to the background script, which draws the icon's badge
  test("adState from the page is sent to the extension, as a boolean", async () => {
    window.postMessage({ type: "adState", value: true }, "*");
    window.postMessage({ type: "adState", value: "yes" }, "*");
    window.postMessage({ type: "adState", value: false }, "*");
    await Bun.sleep(10);
    expect(env.chrome.sent).toEqual([
      { type: "adState", blocking: true },
      { type: "adState", blocking: false },
      { type: "adState", blocking: false },
    ]);
  });

  test("an extension that cannot be reached (reloaded under the page) changes nothing in the page", async () => {
    const send = env.chrome.runtime.sendMessage;
    env.chrome.runtime.sendMessage = () => {
      throw new Error("Extension context invalidated.");
    };
    window.postMessage({ type: "adState", value: true }, "*");
    getSettings();
    await Bun.sleep(10);
    env.chrome.runtime.sendMessage = send;
    expect(replies.at(-1)).toEqual({ type: "setSettings", value: STORED });
  });
});
