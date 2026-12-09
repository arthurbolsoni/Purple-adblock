// F-60 (T-865): content-script.js keeps the backup sessions the page reports ({ type: "purpleKeptSessions" }) in the
// extension's storage and sends them back at the next load ({ type: "keptSessions" }). It checks them as
// serviceWorker/src/modules/stream/kept-sessions.ts does (the same inputs give the same result here). happy-dom's
// postMessage does not give `window` as the event's source, so the page's messages are dispatched with it.
import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "path";
import { usePageEnv } from "../../serviceWorker/test/harness/page-env";
import { KEPT_MAX_AGE_MS, sanitizeSessions, sanitizeStore } from "../../serviceWorker/src/modules/stream/kept-sessions";
const SRC = join(import.meta.dir, "..", "src");

const NOW = Date.now();
const url = (name: string) => `https://video-weaver.example.hls.ttvnw.net/v1/playlist/${name}.m3u8`;
const variant = (name: string, extra: Record<string, unknown> = {}) => ({ quality: "480p", resolution: "852x480", codecs: "avc1.4D401F,mp4a.40.2", bandwidth: 1427999, url: url(name), ...extra });
const session = (type: string, at = NOW, variants = [variant(type)]) => ({ type, at, variants });
// inputs both checks must agree on: extra fields, foreign URLs, old and future times, bad names, too many of each
const TRICKY = [
  { ...session("picture-by-picture"), token: "SECRET", variants: [variant("a", { sig: "SIG", bandwidth: -5, quality: 7 }), { url: "https://evil.example/a.m3u8" }, { url: "http://x.ttvnw.net/a.m3u8" }] },
  session("site@android"),
  session("autoplay~anon"),
  session("Site <b>"),
  session("old", NOW - KEPT_MAX_AGE_MS - 1),
  session("future", NOW + 120_000),
  session("many", NOW, Array.from({ length: 20 }, (_, i) => variant(`v${i}`))),
  session("channel_home_live"),
  session("embed"),
  session("popout"),
];
const STORED: Record<string, unknown> = { "Bad Name": { at: NOW, sessions: [session("site")] }, nosessions: { at: NOW, sessions: [] }, tricky: { at: NOW, sessions: TRICKY } };
for (let i = 0; i < 10; i++) STORED[`channel${i}`] = { at: NOW - i * 1000, sessions: [session("site")] };

const MANIFEST = await Bun.file(join(SRC, "..", "chromium", "manifest.json")).json();
const env = usePageEnv({ chrome: { whitelist: [], keptBackupSessions: STORED }, manifest: MANIFEST });
const fromScript: any[] = [];

beforeAll(async () => {
  window.addEventListener("message", (event: any) => {
    if (event.data?.type === "keptSessions") fromScript.push(event.data.value);
  });
  const source = await Bun.file(join(SRC, "content-script.js")).text();
  new Function(source)();
  await Bun.sleep(10);
});

const post = (data: any, source: any = window) => window.dispatchEvent(new MessageEvent("message", { data, source }));
const stored = () => env.chrome.data.keptBackupSessions;

describe("content script: backup sessions kept across a reload", () => {
  test("`keepBackupSessions` is among the settings read and sent to the page", () => {
    expect(env.chrome.getCalls[0]).toContain("keepBackupSessions");
  });

  test("at the load the stored sessions go to the page, checked as the worker checks them", () => {
    expect(fromScript).toHaveLength(1);
    const sent = fromScript[0];
    expect(sent).toEqual(sanitizeStore(STORED, NOW));
    expect(Object.keys(sent)).toEqual(["tricky", "channel0", "channel1", "channel2"]);
  });

  test("a page's report is stored for its channel, checked as the worker checks it", async () => {
    post({ type: "purpleKeptSessions", channel: "somechannel", sessions: TRICKY });
    await Bun.sleep(10);
    expect(stored().somechannel.sessions).toEqual(sanitizeSessions(TRICKY, NOW));
    expect(stored().somechannel.at).toBeGreaterThanOrEqual(NOW);
    expect(Object.keys(stored())).toHaveLength(4);
    expect(Object.keys(stored())[0]).toBe("somechannel");
  });

  test("reports in a row are all kept; an empty list drops the channel", async () => {
    post({ type: "purpleKeptSessions", channel: "first", sessions: [session("site")] });
    post({ type: "purpleKeptSessions", channel: "second", sessions: [session("popout")] });
    await Bun.sleep(10);
    expect(stored().first.sessions).toEqual([session("site")]);
    expect(stored().second.sessions).toEqual([session("popout")]);
    post({ type: "purpleKeptSessions", channel: "first", sessions: [] });
    await Bun.sleep(10);
    expect(stored().first).toBeUndefined();
  });

  test("a report from another source, or for a bad channel name, is not stored", async () => {
    const before = JSON.stringify(stored());
    post({ type: "purpleKeptSessions", channel: "elsewhere", sessions: [session("site")] }, null);
    post({ type: "purpleKeptSessions", channel: "../bad", sessions: [session("site")] });
    post({ type: "purpleKeptSessions", channel: "ok", sessions: "nope" });
    await Bun.sleep(10);
    expect(JSON.stringify(stored())).toBe(before);
  });
});
