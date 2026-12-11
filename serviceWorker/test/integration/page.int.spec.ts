// index.ts in a page (happy-dom) with fake Worker, XHR and fetch. Characterizes Purple 2.6.7: worker injection (E1),
// settings and quality bridge, pause/play relay (E6) and integrity capture (E9).
// index.ts keeps module state (first worker = main worker), so this is the only file that imports it.
import { beforeAll, describe, expect, test } from "bun:test";
import { silenceConsole } from "../harness/console";
import { FakeWorker, FakeXMLHttpRequest, usePageEnv } from "../harness/page-env";
import WORKER_BUNDLE_STUB from "../stubs/worker-bundle";
import pageWorkerTraces from "../model/traces/page-workers.json";

const WORKER_URL = "https://assets.twitch.tv/assets/amazon-ivs-wasmworker.min-0000.js";
const WORKER_SCRIPT = "/* original twitch worker */";
const INTEGRITY_BODY = JSON.stringify({ token: "INTEGRITY", expiration: 0, request_id: "REQUEST_ID" });

const env = usePageEnv({
  fetchRoutes: { "https://gql.twitch.tv/integrity": () => new Response(INTEGRITY_BODY, { headers: { "x-test": "1" } }) },
});
silenceConsole();

let main: FakeWorker;

// F-29: a Media Source the page's player could use, recording the ranges it is asked to remove
class FakeSourceBuffer {
  removed: [number, number][] = [];
  buffered = { length: 1, start: () => 2, end: () => 34.5 };
  remove(start: number, end: number) {
    this.removed.push([start, end]);
  }
}
class FakeMediaSource {
  addSourceBuffer(_type: string) {
    return new FakeSourceBuffer();
  }
}

// the player's own first message to its worker; Purple sends nothing before it (docs/findings/2026-10-07-l3-server-observations.md)
const PLAYER_INIT = { id: 0, funcName: "init", args: [] };

const nextWindowMessage = (type: string) =>
  new Promise<any>((resolve) => {
    const listener = (event: any) => {
      if (event.data?.type !== type) return;
      window.removeEventListener("message", listener);
      resolve(event.data);
    };
    window.addEventListener("message", listener);
  });

beforeAll(async () => {
  FakeXMLHttpRequest.scripts.set(WORKER_URL, WORKER_SCRIPT);
  (window as any).MediaSource = FakeMediaSource;
  (window as any).SourceBuffer = FakeSourceBuffer;
  await import("../../src/index");
  // the page requests /integrity before the player creates its first worker (directory page, client-side navigation)
  await fetch("https://gql.twitch.tv/integrity", { method: "POST" });
  await Bun.sleep(5);
  main = new (window as any).Worker(WORKER_URL);
  main.postMessage(PLAYER_INIT);
});

describe("worker injection", () => {
  test("downloads the original script with a synchronous XHR", () => {
    expect(FakeXMLHttpRequest.requests).toEqual([{ method: "GET", url: WORKER_URL, async: false }]);
  });

  test("starts the worker from a blob with the worker bundle in front of the original script", async () => {
    expect(main).toBeInstanceOf(FakeWorker);
    expect(main.url).toStartWith("blob:");
    const text = await env.blobText(main.url);
    expect(text.indexOf(WORKER_BUNDLE_STUB)).toBe(0);
    expect(text.trimEnd()).toEndWith(WORKER_SCRIPT);
  });
});

describe("messages", () => {
  test("worker getSettings is forwarded to the window", async () => {
    const message = nextWindowMessage("getSettings");
    main.emit({ type: "getSettings" });
    expect(await message).toEqual({ type: "getSettings", value: null });
  });

  test("window setSettings is sent to the worker", async () => {
    const settings = { whitelist: ["channel"], toggleProxy: false, proxyUrl: "" };
    window.postMessage({ type: "setSettings", value: settings }, "*");
    await Bun.sleep(5);
    expect(main.posted).toContainEqual({ funcName: "setSettings", value: settings });
  });

  // T-401 (F-05): the headers of the page's GQL requests reach the workers
  test("page GQL request headers reach the worker", async () => {
    await fetch("https://gql.twitch.tv/gql", { method: "POST", headers: { "X-Device-Id": "DEVICE_ID", "Client-Version": "CLIENT_VERSION" }, body: "{}" });
    await Bun.sleep(5);
    expect(main.posted).toContainEqual({ funcName: "setGqlHeaders", value: { "X-Device-Id": "DEVICE_ID", "Client-Version": "CLIENT_VERSION" } });
  });

  // T-402 (F-06): a worker's GQL request runs in the page, with the page's fetch from before Purple's hook
  test("the page offers the GQL bridge to the worker", () => {
    expect(main.posted).toContainEqual({ funcName: "setGqlBridge", value: true });
  });

  test("a worker's gqlRequest runs with the page's original fetch, unchanged, and the answer goes back to that worker", async () => {
    const body = JSON.stringify({ operationName: "PlaybackAccessToken", variables: { login: "channel", playerType: "frontpage" } });
    main.emit({ type: "gqlRequest", id: 5, body, headers: { "Client-ID": "CLIENT_ID" } });
    await Bun.sleep(5);
    const call = env.pageFetch.calls.at(-1)!;
    expect(call.url).toBe("https://gql.twitch.tv/gql#origin=twilight");
    expect(call.init).toEqual({ method: "POST", headers: { "Client-ID": "CLIENT_ID" }, body });
    expect(main.posted).toContainEqual({ funcName: "gqlResponse", value: { id: 5, status: 200, body: "" } });
  });

  // T-408 (F-12): the page's token request asks for popout until a setSettings turns forcePopoutToken off (F-63 off,
  // which takes the logged-out request in its place)
  test("the page's PlaybackAccessToken goes as popout, and as the page made it with forcePopoutToken off", async () => {
    const body = JSON.stringify({ operationName: "PlaybackAccessToken", variables: { login: "channel", playerType: "site" } });
    const sentType = () => JSON.parse(env.pageFetch.calls.at(-1)!.init.body).variables.playerType;
    const base = { whitelist: [], toggleProxy: false, proxyUrl: "", embedPageToken: false };

    window.postMessage({ type: "setSettings", value: base }, "*");
    await Bun.sleep(5);
    await fetch("https://gql.twitch.tv/gql", { method: "POST", body });
    expect(sentType()).toBe("popout");

    window.postMessage({ type: "setSettings", value: { ...base, forcePopoutToken: false } }, "*");
    await Bun.sleep(5);
    await fetch("https://gql.twitch.tv/gql", { method: "POST", body });
    expect(sentType()).toBe("site");

    window.postMessage({ type: "setSettings", value: base }, "*");
    await Bun.sleep(5);
    await fetch("https://gql.twitch.tv/gql", { method: "POST", body });
    expect(sentType()).toBe("popout");
  });

  // T-871 (F-63): logged out, the page's token request asks for embed without the device id until a setSettings turns
  // embedPageToken off (then F-12's popout). The logged-in case is in the unit tests: an Authorization sent here would
  // reach the GQL headers the later tests expect.
  test("logged out, the page's PlaybackAccessToken goes as embed without the device id; off, as popout", async () => {
    const body = JSON.stringify({ operationName: "PlaybackAccessToken", variables: { login: "channel", playerType: "site" } });
    const headers = { "Client-ID": "CLIENT_ID", "X-Device-Id": "DEVICE_ID" };
    const last = () => env.pageFetch.calls.at(-1)!.init;
    const sent = () => [JSON.parse(last().body).variables.playerType, new Headers(last().headers).get("X-Device-Id")];
    const base = { whitelist: [], toggleProxy: false, proxyUrl: "" };

    window.postMessage({ type: "setSettings", value: base }, "*");
    await Bun.sleep(5);
    await fetch("https://gql.twitch.tv/gql", { method: "POST", headers, body });
    expect(sent()).toEqual(["embed", null]);
    expect(new Headers(last().headers).get("Client-ID")).toBe("CLIENT_ID");

    window.postMessage({ type: "setSettings", value: { ...base, embedPageToken: false } }, "*");
    await Bun.sleep(5);
    await fetch("https://gql.twitch.tv/gql", { method: "POST", headers, body });
    expect(sent()).toEqual(["popout", "DEVICE_ID"]);

    window.postMessage({ type: "setSettings", value: base }, "*");
    await Bun.sleep(5);
    await fetch("https://gql.twitch.tv/gql", { method: "POST", headers, body });
    expect(sent()).toEqual(["embed", null]);
  });

  test("quality changes reach the worker", () => {
    main.emit({ type: "PlayerQualityChanged", arg: { name: "720p60" } });
    main.emit({ type: "other", arg: { key: "quality", value: { name: "480p" } } });
    expect(main.posted).toContainEqual({ funcName: "setQuality", value: "720p60" });
    expect(main.posted).toContainEqual({ funcName: "setQuality", value: "480p" });
  });

  test("pause and play from the worker are relayed back as player commands", () => {
    main.emit({ type: "pause" });
    main.emit({ type: "play" });
    expect(main.posted).toContainEqual({ funcName: "pause", args: undefined, id: 1 });
    expect(main.posted).toContainEqual({ funcName: "play", args: undefined, id: 1 });
  });

  // E6: the worker dispatches commands by player id; the public IVS SDK created its player as 0 and dropped Purple's
  // pause/play sent as 1 (docs/findings/2026-10-08-level2-player-page.md)
  test("pause and play go to the player the page created in that worker", () => {
    const worker = new (window as any).Worker(WORKER_URL, { name: "sdk" });
    worker.postMessage({ id: 0, funcName: "create", args: [{}, {}] });
    worker.emit({ type: "pause" });
    worker.emit({ type: "play" });
    expect(worker.posted.slice(-2)).toEqual([
      { funcName: "pause", args: undefined, id: 0 },
      { funcName: "play", args: undefined, id: 0 },
    ]);
  });

  // C-13: on twitch.tv the page creates the picture-by-picture player in the main player's worker (id 2, 3, ...)
  // at each picture-by-picture request (docs/findings/2026-10-08-pbyp-player-pause.md)
  test("a player created later in the same worker (picture-by-picture) does not take pause and play", () => {
    const worker = new (window as any).Worker(WORKER_URL, { name: "main" });
    worker.postMessage({ id: 1, funcName: "create", args: [{}, {}] });
    worker.postMessage({ id: 2, funcName: "create", args: [{}, {}] });
    worker.emit({ type: "pause" });
    worker.emit({ type: "play" });
    expect(worker.posted.slice(-2)).toEqual([
      { funcName: "pause", args: undefined, id: 1 },
      { funcName: "play", args: undefined, id: 1 },
    ]);
    worker.postMessage({ id: 2, funcName: "delete", args: [] });
    worker.emit({ type: "pause" });
    expect(worker.posted.at(-1)).toEqual({ funcName: "pause", args: undefined, id: 1 });
  });

  test("once the page deletes that player, the next one it creates takes pause and play", () => {
    const worker = new (window as any).Worker(WORKER_URL, { name: "sdk" });
    worker.postMessage({ id: 0, funcName: "create", args: [{}, {}] });
    worker.postMessage({ id: 0, funcName: "delete", args: [] });
    worker.postMessage({ id: 3, funcName: "create", args: [{}, {}] });
    worker.emit({ type: "pause" });
    expect(worker.posted.at(-1)).toEqual({ funcName: "pause", args: undefined, id: 3 });
  });

  // T-601 (F-15): the page reloads the player through Twitch's React player state and answers the worker
  test("a reload request with no Twitch player in the page is answered not done", () => {
    main.emit({ type: "reload" });
    expect(main.posted.at(-1)).toEqual({ funcName: "reloadResult", value: { ok: false } });
  });

  test("a reload request runs a soft setSrc on the player state under #root and is answered done", () => {
    const setSrc: any[] = [];
    const playerState = { setSrc: (options: any) => setSrc.push(options), setInitialPlaybackSettings() {} };
    const root: any = document.createElement("div");
    root.id = "root";
    root["__reactContainer$test"] = { stateNode: null, child: { stateNode: playerState } };
    document.body.appendChild(root);
    try {
      main.emit({ type: "reload" });
      expect(setSrc).toEqual([{ isNewMediaPlayerInstance: false, refreshAccessToken: false }]);
      expect(main.posted.at(-1)).toEqual({ funcName: "reloadResult", value: { ok: true } });
    } finally {
      root.remove();
    }
  });
});

// T-107: on a direct channel load the player creates two workers and Purple runs in both (T-111)
// (docs/findings/2026-10-07-e2e-harness.md)
// F-29 (T-829): with both tracks in one SourceBuffer, a removal from the buffered start starts at 0, until a
// setSettings turns widenBufferRemovals off
describe("SourceBuffer removals", () => {
  test("widened by default, as asked with widenBufferRemovals off", async () => {
    const buffer: any = new (window as any).MediaSource().addSourceBuffer('video/mp4;codecs="avc1.4D401F,mp4a.40.2"');
    buffer.remove(2, 2.5);
    window.postMessage({ type: "setSettings", value: { whitelist: [], toggleProxy: false, proxyUrl: "", widenBufferRemovals: false } }, "*");
    await Bun.sleep(5);
    buffer.remove(2, 2.5);
    window.postMessage({ type: "setSettings", value: { whitelist: [], toggleProxy: false, proxyUrl: "" } }, "*");
    await Bun.sleep(5);
    buffer.remove(2, 2.5);
    expect(buffer.removed).toEqual([[0, 2.5], [2, 2.5], [0, 2.5]]);
  });
});

// F-33 (T-839): a <video> stuck at the end of a buffered range with media after a hole is moved past the hole, until a
// setSettings turns jumpBufferGaps off (real timers: about 1.5 s for each case)
describe("holes in the buffer", () => {
  const stuckVideo = () => {
    const video: any = document.createElement("video");
    let time = 48;
    Object.defineProperties(video, {
      paused: { value: false, configurable: true },
      seeking: { value: false, configurable: true },
      ended: { value: false, configurable: true },
      currentTime: { get: () => time, set: (value: number) => (time = value), configurable: true },
      buffered: { value: { length: 2, start: (i: number) => [38.04, 50.05][i], end: (i: number) => [48.04, 66.03][i] }, configurable: true },
    });
    document.body.appendChild(video);
    return video;
  };

  test("moved over by default, left with jumpBufferGaps off", async () => {
    const on = stuckVideo();
    try {
      await Bun.sleep(1700);
      expect(on.currentTime).toBeCloseTo(50.1, 5);
    } finally {
      on.remove();
    }
    window.postMessage({ type: "setSettings", value: { whitelist: [], toggleProxy: false, proxyUrl: "", jumpBufferGaps: false } }, "*");
    await Bun.sleep(5);
    const off = stuckVideo();
    try {
      await Bun.sleep(1700);
      expect(off.currentTime).toBe(48);
    } finally {
      off.remove();
      window.postMessage({ type: "setSettings", value: { whitelist: [], toggleProxy: false, proxyUrl: "" } }, "*");
      await Bun.sleep(5);
    }
  });
});

// F-36 (T-841): a <video> that plays, holds 8 s or more ahead and does not move for 6 s gets the Twitch player's pause
// and play with restartStuckPlayer on; off by default, left alone (real timers: about 7 s for each case)
describe("a player that holds media and does not play it", () => {
  const stuckPlayer = () => {
    const calls: string[] = [];
    const player = { pause: () => calls.push("pause"), play: () => (calls.push("play"), Promise.resolve()) };
    const root: any = document.createElement("div");
    root.id = "root";
    root["__reactContainer$stuck"] = { stateNode: null, child: { stateNode: { setPlayerActive() {}, props: { mediaPlayerInstance: { playerInstance: player } } } } };
    document.body.appendChild(root);
    const video: any = document.createElement("video");
    const begun = Date.now();
    Object.defineProperties(video, {
      paused: { value: false, configurable: true },
      ended: { value: false, configurable: true },
      seeking: { value: false, configurable: true },
      currentTime: { get: () => 0.02, set: () => {}, configurable: true },
      buffered: { get: () => ({ length: 1, start: () => 0.02, end: () => 3 + (Date.now() - begun) / 1000 }), configurable: true },
    });
    document.body.appendChild(video);
    return { calls, remove: () => (video.remove(), root.remove()) };
  };

  test("left alone by default", async () => {
    const stuck = stuckPlayer();
    try {
      await Bun.sleep(7200);
      expect(stuck.calls).toEqual([]);
    } finally {
      stuck.remove();
    }
  }, 12_000);

  test("paused and played once with restartStuckPlayer on", async () => {
    window.postMessage({ type: "setSettings", value: { whitelist: [], toggleProxy: false, proxyUrl: "", restartStuckPlayer: true } }, "*");
    await Bun.sleep(5);
    const stuck = stuckPlayer();
    try {
      await Bun.sleep(7200);
      expect(stuck.calls).toEqual(["pause", "play"]);
    } finally {
      stuck.remove();
      window.postMessage({ type: "setSettings", value: { whitelist: [], toggleProxy: false, proxyUrl: "" } }, "*");
      await Bun.sleep(5);
    }
  }, 12_000);
});

describe("worker registry", () => {
  const settings = { whitelist: ["other"], toggleProxy: false, proxyUrl: "" };
  let second: FakeWorker;

  beforeAll(() => {
    second = new (window as any).Worker(WORKER_URL, { name: "second" });
    second.postMessage(PLAYER_INIT);
  });

  test("worker options reach the native Worker", () => {
    expect(second.options).toEqual({ name: "second" });
  });

  test("getSettings from any worker is forwarded to the window", async () => {
    const message = nextWindowMessage("getSettings");
    second.emit({ type: "getSettings" });
    expect(await message).toEqual({ type: "getSettings", value: null });
  });

  test("setSettings reaches every worker", async () => {
    window.postMessage({ type: "setSettings", value: settings }, "*");
    await Bun.sleep(5);
    expect(main.posted.at(-1)).toEqual({ funcName: "setSettings", value: settings });
    expect(second.posted.at(-1)).toEqual({ funcName: "setSettings", value: settings });
  });

  test("pause and play are answered to the worker that asked", () => {
    const before = main.posted.length;
    second.emit({ type: "pause" });
    second.emit({ type: "play" });
    expect(second.posted.slice(-2)).toEqual([
      { funcName: "pause", args: undefined, id: 1 },
      { funcName: "play", args: undefined, id: 1 },
    ]);
    expect(main.posted).toHaveLength(before);
  });

  test("a player state change is answered to the worker that sent it", () => {
    const before = main.posted.length;
    second.emit({ type: "other", arg: { key: "state", value: "Playing" } });
    expect(second.posted.at(-1)).toEqual({ funcName: "Playing" });
    expect(main.posted).toHaveLength(before);
  });

  test("a quality change reaches every worker", () => {
    second.emit({ type: "PlayerQualityChanged", arg: { name: "1080p60" } });
    expect(main.posted.at(-1)).toEqual({ funcName: "setQuality", value: "1080p60" });
    expect(second.posted.at(-1)).toEqual({ funcName: "setQuality", value: "1080p60" });
  });

  test("a worker created later gets the current settings, integrity, GQL headers and quality", async () => {
    await fetch("https://gql.twitch.tv/integrity", { method: "POST" });
    await Bun.sleep(5);
    const later = new (window as any).Worker(WORKER_URL);
    expect(later.posted).toEqual([]);

    later.postMessage(PLAYER_INIT);
    expect(later.posted).toEqual([
      PLAYER_INIT,
      // T-402: offered when the bundle loads
      { funcName: "setGqlBridge", value: true },
      { funcName: "setIntegrity", value: INTEGRITY_BODY },
      { funcName: "setSettings", value: settings },
      // T-401: sent by the "page GQL request headers reach the worker" test above
      { funcName: "setGqlHeaders", value: { "X-Device-Id": "DEVICE_ID", "Client-Version": "CLIENT_VERSION" } },
      { funcName: "setQuality", value: "1080p60" },
    ]);
  });

  // a setIntegrity sent before the player's init killed the player worker on twitch.tv
  test("nothing from Purple reaches a worker before the player's first message", async () => {
    const fresh = new (window as any).Worker(WORKER_URL);
    window.postMessage({ type: "setSettings", value: settings }, "*");
    await Bun.sleep(5);
    fresh.emit({ type: "pause" });
    expect(fresh.posted).toEqual([]);
  });

  test("a terminated worker gets nothing more", async () => {
    second.terminate();
    expect(second.terminated).toBe(1);
    const before = second.posted.length;
    window.postMessage({ type: "setSettings", value: settings }, "*");
    await Bun.sleep(5);
    expect(second.posted).toHaveLength(before);
    expect(main.posted.at(-1)).toEqual({ funcName: "setSettings", value: settings });
  });

  test.each([
    ["answers 404", "https://assets.twitch.tv/missing.js", false],
    ["throws", "https://cross-origin.example/worker.js", true],
  ])("when the script download %s, the worker starts from the original URL and is not registered", async (_, url, throws) => {
    if (throws) FakeXMLHttpRequest.throwing.add(url);
    const worker = new (window as any).Worker(url);
    expect(worker).toBeInstanceOf(FakeWorker);
    expect(worker.url).toBe(url);
    worker.postMessage(PLAYER_INIT);
    window.postMessage({ type: "setSettings", value: settings }, "*");
    await Bun.sleep(5);
    expect(worker.posted).toEqual([PLAYER_INIT]);
  });
});

describe("integrity capture", () => {
  test("an /integrity response from before the first worker reaches it right after the player's first message", () => {
    // the GQL bridge offer (T-402) is broadcast when the bundle loads, before the /integrity response
    expect(main.posted.slice(0, 3)).toEqual([PLAYER_INIT, { funcName: "setGqlBridge", value: true }, { funcName: "setIntegrity", value: INTEGRITY_BODY }]);
  });

  // T-106: the page gets the original response; the token is read from a clone
  test("the /integrity response is sent to the worker and the page gets the original response", async () => {
    const response = await fetch("https://gql.twitch.tv/integrity", { method: "POST" });
    await Bun.sleep(5);

    expect(response).toBe(env.pageFetch.calls.at(-1)!.response);
    expect(await response.text()).toBe(INTEGRITY_BODY);
    expect(response.headers.get("x-test")).toBe("1");
    expect(main.posted).toContainEqual({ funcName: "setIntegrity", value: INTEGRITY_BODY });
  });

  test("other requests go to the original fetch and the page gets the same response, unread", async () => {
    const before = main.posted.length;
    const response = await fetch("https://gql.twitch.tv/gql", { method: "POST", body: "{}" });
    expect(response).toBe(env.pageFetch.calls.at(-1)!.response);
    expect(response.bodyUsed).toBe(false);
    expect(env.pageFetch.calls.map((c) => c.url)).toContain("https://gql.twitch.tv/gql");
    expect(main.posted).toHaveLength(before);
  });
});

// T-110: the page keeps the worker's debug events in window.__purple.events, only with `debug` on
describe("debug events", () => {
  const event = (n: number) => ({ type: "purpleEvent", event: { type: "adDetected", channel: "channel", at: n } });

  test("with debug off, events are dropped and window.__purple is not created", () => {
    main.emit(event(1));
    expect((window as any).__purple).toBeUndefined();
  });

  test("with debug on, events reach window.__purple.events, the last 500 only", async () => {
    window.postMessage({ type: "setSettings", value: { whitelist: [], debug: true } }, "*");
    await Bun.sleep(5);
    expect((window as any).__purple).toEqual({ events: [] });

    for (let n = 0; n < 510; n++) main.emit(event(n));

    const events = (window as any).__purple.events;
    expect(events).toHaveLength(500);
    expect(events[0]).toEqual({ type: "adDetected", channel: "channel", at: 10 });
    expect(events.at(-1).at).toBe(509);
  });
});

// T-301: client-side ads (B-025) answered in the page; counted per break type
describe("client-side ads", () => {
  const ADS = (bp: string) => `https://edge.ads.twitch.tv/ads?bp=${bp}&u=x`;
  const csaiEvents = () => ((window as any).__purple?.events ?? []).filter((e: any) => e.type === "csaiBlocked");

  test("by default a fetch to edge.ads.twitch.tv gets an empty 200 and never reaches the network", async () => {
    const before = env.pageFetch.calls.length;
    const response = await fetch(ADS("preroll"));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(env.pageFetch.calls).toHaveLength(before);
  });

  test("blocked requests are counted per break type in the debug events", async () => {
    await fetch(ADS("midroll"));
    await fetch(ADS("midroll"));
    const events = csaiEvents();
    expect(events.at(-1)).toMatchObject({ type: "csaiBlocked", bp: "midroll", count: 2 });
    expect(events.some((e: any) => e.bp === "preroll" && e.count === 1)).toBe(true);
  });

  test("with blockCsai off, the request reaches the network", async () => {
    window.postMessage({ type: "setSettings", value: { whitelist: [], debug: true, blockCsai: false } }, "*");
    await Bun.sleep(5);
    await fetch(ADS("midroll"));
    expect(env.pageFetch.calls.at(-1)!.url).toBe(ADS("midroll"));
  });
});

// T-010: index.ts and the worker registry against the Quint model (test/model/page-workers.qnt). Each trace in
// test/model/traces/page-workers.json (`bun run model:traces page-workers`) is replayed step by step on new workers: the
// player creates them, with Purple's code or without (no script), the page posts its own messages to them (its first
// one, creating and deleting players), the content script sets the settings, Purple's code in a worker asks for pause
// or play or reports a quality, and a worker is terminated; after each step what each worker got must be what the model
// says. The registry is this file's (index.ts keeps module state): the model starts once it holds settings s0 and
// quality q0, and the messages it does not track (setGqlBridge, setIntegrity, setGqlHeaders) are left out.
describe("the page and its workers against the Quint model (T-010)", () => {
  type Sent = [name: string, value: string, id: number][];
  type State = [action: string, worker: number, arg: string, id: number, value: string, sent1: Sent, sent2: Sent];
  const MISSING = "https://assets.twitch.tv/assets/missing-worker.js"; // Purple cannot download it: its code does not run
  const TRACKED: Record<string, string> = { init: "init", create: "create", delete: "delete", setSettings: "settings", setQuality: "quality", pause: "pause", play: "play" };
  // window.postMessage reaches index.ts on a later task
  const settle = () => Bun.sleep(5);

  for (const trace of pageWorkerTraces as { name: string; states: State[] }[]) {
    test(trace.name, async () => {
      window.postMessage({ type: "setSettings", value: "s0" }, "*");
      await settle();
      main.emit({ type: "PlayerQualityChanged", arg: { name: "q0" } });
      const workers: Record<number, FakeWorker> = {};
      const seen: Record<number, number> = {};
      // what a worker got since the last step, as the model writes it
      const got = (w: number): Sent => {
        const worker = workers[w];
        if (!worker) return [];
        const out = worker.posted
          .slice(seen[w])
          .filter((m: any) => m?.funcName in TRACKED)
          .map((m: any): Sent[number] => (m.funcName === "setSettings" || m.funcName === "setQuality" ? [TRACKED[m.funcName], m.value, -1] : [TRACKED[m.funcName], "", m.id]));
        seen[w] = worker.posted.length;
        return out;
      };

      for (const [index, [action, worker, arg, id, value, sent1, sent2]] of trace.states.entries()) {
        if (action === "create") {
          workers[worker] = new (window as any).Worker(arg === "injected" ? WORKER_URL : MISSING);
          seen[worker] = 0;
        } else if (action === "page") workers[worker].postMessage({ id, funcName: arg, args: arg === "create" ? [{}, {}] : [] });
        else if (action === "setSettings") {
          window.postMessage({ type: "setSettings", value: arg }, "*");
          await settle();
        } else if (action === "emit") workers[worker].emit(arg === "quality" ? { type: "PlayerQualityChanged", arg: { name: value } } : { type: arg });
        else if (action === "terminate") workers[worker].terminate();
        expect({ index, action, got: [got(1), got(2)] }).toEqual({ index, action, got: [sent1, sent2] });
      }
      // out of the registry before the next trace
      for (const worker of Object.values(workers)) worker.terminate();
    });
  }
});

// F-30 (T-605): what each worker says about its break ("adState") reaches the window once per change of the page's
// state, for the content script; a worker that ends takes its break with it
describe("ad state for the icon's badge", () => {
  const heard: boolean[] = [];
  let third: FakeWorker;

  beforeAll(() => {
    window.addEventListener("message", (event: any) => {
      if (event.data?.type === "adState") heard.push(event.data.value);
    });
    third = new (window as any).Worker(WORKER_URL);
    third.postMessage(PLAYER_INIT);
  });

  test("a break in one worker, then in two, until the last one is over", async () => {
    main.emit({ type: "adState", blocking: true });
    third.emit({ type: "adState", blocking: true });
    main.emit({ type: "adState", blocking: false });
    await Bun.sleep(5);
    expect(heard).toEqual([true]);
    third.emit({ type: "adState", blocking: false });
    await Bun.sleep(5);
    expect(heard).toEqual([true, false]);
  });

  test("a worker terminated in its break ends it", async () => {
    third.emit({ type: "adState", blocking: true });
    await Bun.sleep(5);
    third.terminate();
    await Bun.sleep(5);
    expect(heard).toEqual([true, false, true, false]);
  });
});

// F-31 (T-606): the diagnostic log's entries reach the window ("purpleDiag") from the worker's events and break state,
// on by default; window.__purple.events stays debug only (F-17); with diagnostics false nothing is posted
describe("diagnostic log", () => {
  const IVS = "https://assets.twitch.tv/assets/player-worker-diag.js";
  const IVS_SCRIPT = "importScripts('https://assets.twitch.tv/assets/amazon-ivs-wasmworker.min-3c5ad1e0.js')";
  const posted: any[] = [];
  // this block's entries: the badge tests above left breaks of the page's channel ("channel") waiting for their batch
  const diag = () => posted.flatMap((message) => message.entries).filter((entry: any) => entry.channel === "channel_a");
  const settle = () => Bun.sleep(5);
  let worker: FakeWorker;

  beforeAll(async () => {
    window.addEventListener("message", (event: any) => {
      if (event.data?.type === "purpleDiag") posted.push(event.data);
    });
    window.postMessage({ type: "setSettings", value: { whitelist: [], debug: false } }, "*");
    await settle();
    FakeXMLHttpRequest.scripts.set(IVS, IVS_SCRIPT);
    worker = new (window as any).Worker(IVS);
    worker.postMessage(PLAYER_INIT);
  });

  // the test page's Worker, fetch and XHR are fakes, not native code: another script's, as far as Purple can tell
  test("a channel's load with the player's build and the conflicts found before Purple; an error at once (its name only)", async () => {
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_a", at: 1 } });
    worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_a", at: 2 } });
    await settle();
    expect(diag().map((e: any) => [e.type, e.channel, e.level, e.data])).toEqual([
      ["load", "channel_a", "info", { player: "3c5ad1e0", worker: "injected" }],
      ["conflict", "channel_a", "warn", { what: "worker", when: "before" }],
      ["conflict", "channel_a", "warn", { what: "fetch", when: "before" }],
      ["conflict", "channel_a", "warn", { what: "xhr", when: "before" }],
      ["error", "channel_a", "error", { name: "TypeError", where: "playlist" }],
    ]);
  });

  test("a script that replaces fetch after Purple: a conflict after, at the next load", async () => {
    const hooked = window.fetch;
    window.fetch = (async () => new Response("")) as any;
    try {
      worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_b", at: 1 } });
    } finally {
      window.fetch = hooked;
    }
    worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_b", at: 2 } });
    await settle();
    const conflicts = posted.flatMap((m) => m.entries).filter((e: any) => e.channel === "channel_b" && e.type === "conflict");
    expect(conflicts.map((e: any) => e.data)).toContainEqual({ what: "fetch", when: "after" });
    expect(conflicts.map((e: any) => e.data)).not.toContainEqual({ what: "worker", when: "after" });
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_a", at: 3 } });
  });

  // T-838: on twitch.tv the page itself wraps fetch and XMLHttpRequest.prototype.open after Purple, calling through to
  // Purple's hooks (Firefox 161, a profile with Purple alone, 2026-11-27): no conflict while the page's calls still
  // reach them since the last load
  test("a script that wraps fetch and XHR open after Purple and calls through: no conflict after", async () => {
    const hookedFetch = window.fetch;
    const hookedOpen = XMLHttpRequest.prototype.open;
    window.fetch = function (this: any, ...args: any[]) {
      return (hookedFetch as any).apply(this, args);
    } as any;
    XMLHttpRequest.prototype.open = function (this: any, ...args: any[]) {
      return (hookedOpen as any).apply(this, args);
    } as any;
    try {
      worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_c", at: 1 } });
      await window.fetch("https://gql.twitch.tv/gql", { method: "POST", body: "{}" }).catch(() => {});
      new XMLHttpRequest().open("GET", "https://www.twitch.tv/x");
      worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_d", at: 2 } });
      worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_d", at: 3 } });
    } finally {
      window.fetch = hookedFetch;
      XMLHttpRequest.prototype.open = hookedOpen;
    }
    await settle();
    const after = posted.flatMap((m) => m.entries).filter((e: any) => e.channel === "channel_d" && e.type === "conflict" && e.data.when === "after");
    expect(posted.flatMap((m) => m.entries).some((e: any) => e.channel === "channel_d" && e.type === "load")).toBe(true);
    expect(after).toEqual([]);
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_a", at: 3 } });
  });

  // T-844: in the logs of #113 with 2.8.1 the page's first load came after its GQL fetch calls and before any XHR call,
  // so twitch.tv's wrapper of XHR open still read as a conflict; fetch did not
  const afterConflicts = (channel: string) =>
    posted
      .flatMap((m) => m.entries)
      .filter((e: any) => e.channel === channel && e.type === "conflict" && e.data.when === "after")
      .map((e: any) => e.data.what);

  test("a wrapper of XHR open that calls through, with no XHR call before the load: no conflict after", async () => {
    const hookedOpen = XMLHttpRequest.prototype.open;
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_e", at: 1 } });
    XMLHttpRequest.prototype.open = function (this: any, ...args: any[]) {
      return (hookedOpen as any).apply(this, args);
    } as any;
    try {
      await window.fetch("https://gql.twitch.tv/gql", { method: "POST", body: "{}" }).catch(() => {});
      worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_f", at: 2 } });
      worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_f", at: 3 } });
    } finally {
      XMLHttpRequest.prototype.open = hookedOpen;
    }
    await settle();
    expect(posted.flatMap((m) => m.entries).some((e: any) => e.channel === "channel_f" && e.type === "load")).toBe(true);
    expect(afterConflicts("channel_f")).toEqual([]);
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_a", at: 3 } });
  });

  test("a replacement of XHR open that does not call through, with no XHR call before the load: a conflict after", async () => {
    const hookedOpen = XMLHttpRequest.prototype.open;
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_g", at: 1 } });
    XMLHttpRequest.prototype.open = function () {} as any;
    try {
      await window.fetch("https://gql.twitch.tv/gql", { method: "POST", body: "{}" }).catch(() => {});
      worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_h", at: 2 } });
      worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_h", at: 3 } });
    } finally {
      XMLHttpRequest.prototype.open = hookedOpen;
    }
    await settle();
    expect(afterConflicts("channel_h")).toEqual(["xhr"]);
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_a", at: 3 } });
  });

  test("a replacement of XHR open that throws: a conflict after, and the load is still written", async () => {
    const hookedOpen = XMLHttpRequest.prototype.open;
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_i", at: 1 } });
    XMLHttpRequest.prototype.open = function () {
      throw new Error("blocked");
    } as any;
    try {
      worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_j", at: 2 } });
      worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_j", at: 3 } });
    } finally {
      XMLHttpRequest.prototype.open = hookedOpen;
    }
    await settle();
    expect(posted.flatMap((m) => m.entries).some((e: any) => e.channel === "channel_j" && e.type === "load")).toBe(true);
    expect(afterConflicts("channel_j")).toEqual(["xhr"]);
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_a", at: 3 } });
  });

  // the check's own call counts for that check only: a wrapper that called through at one load and a replacement that
  // does not at the next, with no XHR call between them
  test("a wrapper that calls through, then a replacement that does not: no conflict at the first load, one at the next", async () => {
    const hookedOpen = XMLHttpRequest.prototype.open;
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_a", at: 1 } });
    XMLHttpRequest.prototype.open = function (this: any, ...args: any[]) {
      return (hookedOpen as any).apply(this, args);
    } as any;
    try {
      worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_k", at: 2 } });
      worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_k", at: 3 } });
      XMLHttpRequest.prototype.open = function () {} as any;
      worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_l", at: 4 } });
      worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_l", at: 5 } });
    } finally {
      XMLHttpRequest.prototype.open = hookedOpen;
    }
    await settle();
    expect(afterConflicts("channel_k")).toEqual([]);
    expect(afterConflicts("channel_l")).toEqual(["xhr"]);
    worker.emit({ type: "purpleEvent", event: { type: "channelLoaded", channel: "channel_a", at: 6 } });
  });

  test("window.__purple.events is not fed with debug off", () => {
    const before = (window as any).__purple?.events.length;
    worker.emit({ type: "purpleEvent", event: { type: "adDetected", channel: "channel_a", at: 3 } });
    expect((window as any).__purple?.events.length).toBe(before);
  });

  test("a client-side break: its start from the worker's adState, its roll from the ad request the page blocked; the badge's message is unchanged", async () => {
    const badge: any[] = [];
    const listener = (event: any) => event.data?.type === "adState" && badge.push(event.data);
    window.addEventListener("message", listener);
    worker.emit({ type: "adState", blocking: true, kind: "csai", declared: 60 });
    expect((await fetch("https://edge.ads.twitch.tv/ads?bp=midroll&u=x")).status).toBe(200);
    worker.emit({ type: "purpleEvent", event: { type: "error", name: "RangeError", where: "playlist", channel: "channel_a", at: 4 } });
    worker.emit({ type: "adState", blocking: false });
    await settle();
    window.removeEventListener("message", listener);
    expect(badge).toEqual([{ type: "adState", value: true }, { type: "adState", value: false }]);
    expect(diag().find((e: any) => e.type === "breakStart")).toMatchObject({ channel: "channel_a", data: { kind: "csai", roll: "midroll", declared: 60 } });
  });

  // earlier tests changed the quality within the last 10 s; turning diagnostics off and on starts it over
  test("the player's quality, as the worker reports it", async () => {
    window.postMessage({ type: "setSettings", value: { whitelist: [], diagnostics: false } }, "*");
    await settle();
    window.postMessage({ type: "setSettings", value: { whitelist: [] } }, "*");
    await settle();
    worker.emit({ type: "PlayerQualityChanged", arg: { name: "480p30" } });
    worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_a", at: 5 } });
    await settle();
    expect(diag().filter((e: any) => e.type === "quality").map((e: any) => e.data)).toEqual([{ name: "480p30" }]);
  });

  test("a worker Purple could not get into is a warning", async () => {
    const before = posted.length;
    new (window as any).Worker("https://assets.twitch.tv/missing-diag.js");
    worker.emit({ type: "purpleEvent", event: { type: "error", name: "Error", where: "usher", channel: "channel_a", at: 5 } });
    await settle();
    expect(posted.slice(before).flatMap((m) => m.entries).find((e: any) => e.type === "load")).toMatchObject({ level: "warn", data: { player: "unknown", worker: "fallback" } });
  });

  test("with diagnostics false, nothing is posted", async () => {
    window.postMessage({ type: "setSettings", value: { whitelist: [], diagnostics: false } }, "*");
    await settle();
    const before = posted.length;
    worker.emit({ type: "purpleEvent", event: { type: "error", name: "TypeError", where: "playlist", channel: "channel_a", at: 6 } });
    worker.emit({ type: "adState", blocking: true, kind: "stitched" });
    await Bun.sleep(1100);
    expect(posted.length).toBe(before);
    worker.emit({ type: "adState", blocking: false });
    window.postMessage({ type: "setSettings", value: { whitelist: [] } }, "*");
    await settle();
  });
});

// F-60 (T-865): the backup sessions kept across a reload, between the content script, the page and the workers
describe("kept backup sessions", () => {
  const NOW = Date.now();
  const session = (type: string) => ({ type, at: NOW, variants: [{ quality: "480p", resolution: "852x480", codecs: "avc1.4D401F", bandwidth: 1, url: `https://video-weaver.example.hls.ttvnw.net/v1/playlist/${type}.m3u8` }] });

  test("the content script's stored sessions reach every worker, checked", async () => {
    window.postMessage({ type: "keptSessions", value: { channel_a: { at: NOW, sessions: [session("picture-by-picture"), { type: "site", at: NOW, variants: [{ url: "https://evil.example/a.m3u8" }] }] } } }, "*");
    await Bun.sleep(5);
    expect(main.posted).toContainEqual({ funcName: "setKeptSessions", value: { channel_a: { at: NOW, sessions: [session("picture-by-picture")] } } });
  });

  test("a worker's report goes to the content script (the extension spoke), and to the workers created later only", async () => {
    window.postMessage({ type: "setSettings", value: { whitelist: [] } }, "*");
    await Bun.sleep(5);
    const message = nextWindowMessage("purpleKeptSessions");
    const before = main.posted.length;
    main.emit({ type: "backupSessions", channel: "channel_b", sessions: [session("popout")] });
    expect(await message).toEqual({ type: "purpleKeptSessions", channel: "channel_b", sessions: [session("popout")] });
    expect(main.posted.slice(before).filter((m: any) => m.funcName === "setKeptSessions")).toEqual([]);
    const later = new (window as any).Worker(WORKER_URL);
    later.postMessage(PLAYER_INIT);
    const kept = later.posted.filter((m: any) => m.funcName === "setKeptSessions");
    expect(Object.keys(kept.at(-1).value).sort()).toEqual(["channel_a", "channel_b"]);
  });

  test("with keepBackupSessions false a worker's report goes nowhere", async () => {
    window.postMessage({ type: "setSettings", value: { whitelist: [], keepBackupSessions: false } }, "*");
    await Bun.sleep(5);
    let heard = false;
    const listener = (event: any) => event.data?.type === "purpleKeptSessions" && (heard = true);
    window.addEventListener("message", listener);
    main.emit({ type: "backupSessions", channel: "channel_c", sessions: [session("popout")] });
    await Bun.sleep(5);
    window.removeEventListener("message", listener);
    expect(heard).toBe(false);
    window.postMessage({ type: "setSettings", value: { whitelist: [] } }, "*");
    await Bun.sleep(5);
  });
});
