import { describe, expect, test } from "bun:test";
import { createPlayerVideo, pausePlayTwitchPlayer, reloadTwitchPlayer } from "../../../src/page/player-reload";

// A React fiber tree as Twitch's page has it: the player component (setPlayerActive, props.mediaPlayerInstance) and
// the player state component (setSrc, setInitialPlaybackSettings) somewhere under #root.
const fiber = (stateNode: any, child?: any, sibling?: any) => ({ stateNode, child, sibling });

const twitchPage = (rootKey: "fiber" | "legacy" = "fiber", saved: Record<string, string> = { "video-quality": JSON.stringify({ default: "480p30" }) }) => {
  const setSrc: any[] = [];
  let played = 0;
  const player = { play: () => (played++, Promise.resolve()), core: { state: { quality: { group: "720p60" } } } };
  const playerState = { setSrc: (options: any) => setSrc.push(options), setInitialPlaybackSettings() {} };
  const holder = { setPlayerActive() {}, props: { mediaPlayerInstance: { playerInstance: player } } };
  const tree = fiber(null, fiber({}, fiber(holder, undefined, fiber({ other: true }, undefined, fiber(playerState)))));
  const root: any = rootKey === "fiber" ? { "__reactContainer$x1y2": tree } : { _reactRootContainer: { _internalRoot: { current: tree } } };
  const storage = new Map<string, string>(Object.entries(saved));
  return {
    doc: { querySelector: (selector: string) => (selector === "#root" ? root : null) },
    storage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    setSrc,
    played: () => played,
    stored: storage,
    playerState,
  };
};

describe("reloadTwitchPlayer (T-601)", () => {
  test("finds the player state under #root and reloads with a soft setSrc, keeping the quality", () => {
    const page = twitchPage();
    expect(reloadTwitchPlayer(page.doc, page.storage)).toBe(true);
    expect(page.setSrc).toEqual([{ isNewMediaPlayerInstance: false, refreshAccessToken: false }]);
    expect(page.stored.get("video-quality")).toBe(JSON.stringify({ default: "720p60" }));
    expect(page.played()).toBe(1);
  });

  // the reference script's issue #342: under Auto Twitch saves {"default":"auto"}; writing the rendition
  // Auto had picked pinned the reloaded player to it for the rest of the session
  test("the viewer on Auto, or no quality saved: the saved quality is left as it is", () => {
    const auto = twitchPage("fiber", { "video-quality": JSON.stringify({ default: "auto" }) });
    expect(reloadTwitchPlayer(auto.doc, auto.storage)).toBe(true);
    expect(auto.stored.get("video-quality")).toBe(JSON.stringify({ default: "auto" }));
    const none = twitchPage("fiber", {});
    expect(reloadTwitchPlayer(none.doc, none.storage)).toBe(true);
    expect(none.stored.has("video-quality")).toBe(false);
    const broken = twitchPage("fiber", { "video-quality": "{" });
    expect(reloadTwitchPlayer(broken.doc, broken.storage)).toBe(true);
    expect(broken.stored.get("video-quality")).toBe("{");
  });

  test("works with the legacy React root container", () => {
    const page = twitchPage("legacy");
    expect(reloadTwitchPlayer(page.doc, page.storage)).toBe(true);
    expect(page.setSrc).toHaveLength(1);
  });

  test("without #root or without a player state, nothing happens and it returns false", () => {
    expect(reloadTwitchPlayer({ querySelector: () => null })).toBe(false);
    const empty = { querySelector: () => ({ "__reactContainer$x": fiber({}, fiber({})) }) };
    expect(reloadTwitchPlayer(empty)).toBe(false);
  });

  test("a setSrc that throws returns false instead of breaking the page", () => {
    const page = twitchPage();
    page.playerState.setSrc = () => {
      throw new Error("renamed");
    };
    expect(reloadTwitchPlayer(page.doc, page.storage)).toBe(false);
  });
});

// F-36 (T-841): the Twitch player's own pause and play, from the page
describe("pausePlayTwitchPlayer (T-841)", () => {
  const withPlayer = (player: any) => {
    const holder = { setPlayerActive() {}, props: { mediaPlayerInstance: { playerInstance: player } } };
    const root: any = { "__reactContainer$x1y2": fiber(null, fiber({}, fiber(holder))) };
    return { querySelector: (selector: string) => (selector === "#root" ? root : null) };
  };

  test("pauses, then plays, the player under #root", () => {
    const calls: string[] = [];
    const doc = withPlayer({ pause: () => calls.push("pause"), play: () => (calls.push("play"), Promise.resolve()) });
    expect(pausePlayTwitchPlayer(doc)).toBe(true);
    expect(calls).toEqual(["pause", "play"]);
  });

  test("no #root, no player, or a pause that throws: false, and nothing reaches the page", () => {
    expect(pausePlayTwitchPlayer({ querySelector: () => null })).toBe(false);
    expect(pausePlayTwitchPlayer(withPlayer({}))).toBe(false);
    const throwing = withPlayer({ pause: () => { throw new Error("boom"); }, play: () => Promise.resolve() });
    expect(pausePlayTwitchPlayer(throwing)).toBe(false);
    const rejecting = withPlayer({ pause() {}, play: () => Promise.reject(new Error("not allowed")) });
    expect(pausePlayTwitchPlayer(rejecting)).toBe(true);
  });
});

// F-44 to F-48 (T-851, T-852): the player's <video> for the page recoveries
describe("createPlayerVideo", () => {
  test("the player's getHTMLVideoElement, kept while it is in the document; else the first <video> playing a blob: URL", () => {
    const element: any = { isConnected: true };
    let looked = 0;
    const player = { getHTMLVideoElement: () => (looked++, element) };
    const holder = { setPlayerActive() {}, props: { mediaPlayerInstance: { playerInstance: player } } };
    const root = { "__reactContainer$x": fiber(null, fiber(holder)) };
    const doc = { querySelector: (selector: string) => (selector === "#root" ? root : null), querySelectorAll: () => [] };
    const video = createPlayerVideo(doc);
    expect(video()).toBe(element);
    expect(video()).toBe(element);
    expect(looked).toBe(1);
    element.isConnected = false;
    expect(video()).toBe(element);
    expect(looked).toBe(2);

    const blob = { currentSrc: "blob:https://www.twitch.tv/1", isConnected: true };
    const plain = { querySelector: () => null, querySelectorAll: () => [{ currentSrc: "https://m.media-amazon.com/a.mp4" }, blob] };
    expect(createPlayerVideo(plain)()).toBe(blob);
    expect(createPlayerVideo({ querySelector: () => null, querySelectorAll: () => [] })()).toBeNull();
    expect(createPlayerVideo({ querySelector: () => { throw new Error("x"); } })()).toBeNull();
  });
});
