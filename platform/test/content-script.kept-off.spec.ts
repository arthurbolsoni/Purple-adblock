// F-60 (T-865): with keepBackupSessions off the content script removes the stored sessions at the load, sends the page
// an empty store and stores no report
import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "path";
import { usePageEnv } from "../../serviceWorker/test/harness/page-env";
const SRC = join(import.meta.dir, "..", "src");

const NOW = Date.now();
const session = { type: "site", at: NOW, variants: [{ quality: "480p", resolution: "852x480", codecs: "", bandwidth: 1, url: "https://video-weaver.example.hls.ttvnw.net/v1/playlist/a.m3u8" }] };
const MANIFEST = await Bun.file(join(SRC, "..", "chromium", "manifest.json")).json();
const env = usePageEnv({ chrome: { keepBackupSessions: false, keptBackupSessions: { channel: { at: NOW, sessions: [session] } } }, manifest: MANIFEST });
const fromScript: any[] = [];

beforeAll(async () => {
  window.addEventListener("message", (event: any) => {
    if (event.data?.type === "keptSessions") fromScript.push(event.data.value);
  });
  const source = await Bun.file(join(SRC, "content-script.js")).text();
  new Function(source)();
  await Bun.sleep(10);
});

describe("content script: keepBackupSessions off", () => {
  test("the stored sessions go, none reach the page, and a report is not stored", async () => {
    expect(fromScript).toEqual([{}]); // the page learns the extension is there, with nothing to keep
    expect(env.chrome.data.keptBackupSessions).toBeUndefined();
    window.dispatchEvent(new MessageEvent("message", { data: { type: "purpleKeptSessions", channel: "channel", sessions: [session] }, source: window }));
    await Bun.sleep(10);
    expect(env.chrome.data.keptBackupSessions).toBeUndefined();
  });
});
