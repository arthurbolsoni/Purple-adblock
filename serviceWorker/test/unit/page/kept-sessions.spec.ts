// F-60 (T-865): the page's side of the backup sessions kept across a reload
import { describe, expect, test } from "bun:test";
import { KEPT_STORAGE_KEY, createKeptSessions } from "../../../src/page/kept-sessions";
import { KEPT_MAX_AGE_MS } from "../../../src/modules/stream/kept-sessions";

const NOW = Date.parse("2026-12-09T03:00:00.000Z");
const URL_480 = "https://video-weaver.example.hls.ttvnw.net/v1/playlist/picture-480.m3u8";
const session = (type: string, at = NOW, url = URL_480) => ({ type, at, variants: [{ quality: "480p", resolution: "852x480", codecs: "avc1.4D401F,mp4a.40.2", bandwidth: 1427999, url }] });

function setup(stored?: unknown) {
  const items = new Map<string, string>();
  if (stored !== undefined) items.set(KEPT_STORAGE_KEY, typeof stored === "string" ? stored : JSON.stringify(stored));
  const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) };
  const posted: any[] = [];
  const broadcast: any[] = [];
  const remembered: any[] = [];
  let now = NOW;
  const kept = createKeptSessions({ storage, post: (m) => posted.push(m), broadcast: (s) => broadcast.push(s), remember: (s) => remembered.push(s), now: () => now });
  return { kept, items, posted, broadcast, remembered, advance: (ms: number) => (now += ms) };
}

describe("kept sessions in the page", () => {
  test("the userscript: the tab's sessionStorage read at the start (for later workers), each worker's report written back", () => {
    const t = setup({ channel: { at: NOW - 1000, sessions: [session("picture-by-picture", NOW - 1000)] } });
    expect(t.remembered).toEqual([{ channel: { at: NOW - 1000, sessions: [session("picture-by-picture", NOW - 1000)] } }]);
    t.kept.fromWorker("channel", [session("popout")]);
    expect(t.posted).toEqual([]);
    expect(JSON.parse(t.items.get(KEPT_STORAGE_KEY)!)).toEqual({ channel: { at: NOW, sessions: [session("popout")] } });
    expect(t.remembered.at(-1)).toEqual({ channel: { at: NOW, sessions: [session("popout")] } });
    t.kept.fromWorker("channel", []);
    expect(t.items.has(KEPT_STORAGE_KEY)).toBe(false);
  });

  test("a stored value that is not JSON, or only old sessions, gives nothing", () => {
    expect(setup("{nope").remembered).toEqual([]);
    expect(setup({ channel: { at: NOW, sessions: [session("site", NOW - KEPT_MAX_AGE_MS - 1)] } }).remembered).toEqual([]);
  });

  test("the extension: the content script's sessions go to every worker; each worker's report goes to the content script, not to sessionStorage", () => {
    const t = setup();
    t.kept.fromExtension({ channel: { at: NOW, sessions: [session("site")] }, "Bad Name": { at: NOW, sessions: [session("site")] } });
    expect(t.broadcast).toEqual([{ channel: { at: NOW, sessions: [session("site")] } }]);
    t.kept.fromWorker("other", [session("embed"), { type: "embed", at: NOW, variants: [{ url: "https://evil.example/a.m3u8" }] }]);
    expect(t.posted).toEqual([{ type: "purpleKeptSessions", channel: "other", sessions: [session("embed")] }]);
    expect(t.items.has(KEPT_STORAGE_KEY)).toBe(false);
    expect(t.kept.current()).toEqual({ channel: { at: NOW, sessions: [session("site")] }, other: { at: NOW, sessions: [session("embed")] } });
  });

  test("an empty store from the content script marks the extension; a bad channel name is ignored", () => {
    const t = setup();
    t.kept.fromExtension({});
    expect(t.broadcast).toEqual([{}]);
    t.kept.fromWorker("../x", [session("site")]);
    t.kept.fromWorker("channel", [session("site")]);
    expect(t.posted).toEqual([{ type: "purpleKeptSessions", channel: "channel", sessions: [session("site")] }]);
  });

  test("keepBackupSessions off: nothing is kept, the userscript's sessions go, and the content script's are not sent on", () => {
    const t = setup({ channel: { at: NOW, sessions: [session("site")] } });
    t.kept.setEnabled(false);
    expect(t.items.has(KEPT_STORAGE_KEY)).toBe(false);
    t.kept.fromWorker("channel", [session("site")]);
    t.kept.fromExtension({ channel: { at: NOW, sessions: [session("site")] } });
    expect(t.posted).toEqual([]);
    expect(t.broadcast).toEqual([]);
    expect(t.kept.current()).toEqual({});
  });
});
