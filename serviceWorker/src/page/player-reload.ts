// Reload of the Twitch player from the page at the end of an ad break (F-15, T-601).
//
// findReactNode and the root lookup in findReactRootNode are copied from TwitchAdSolutions' uBlock Origin scriptlet,
// the one Brave ships (getPlayerAndState), with the document passed in instead of read from the global:
//   by ryanbr, the maintained fork, at commit 74f1248: https://github.com/ryanbr/TwitchAdSolutions/tree/74f1248f22a61fcbb559882f93cb60ca25b414e8
//   by pixeltris, the original project: https://github.com/pixeltris/TwitchAdSolutions
//   Brave ships the same file without its first line, the uBO resource header, at commit 6034635:
//   https://github.com/brave/adblock-resources/tree/60346357addf85035833f3731cb025b058f9600d
//   (THIRD-PARTY-NOTICES.md)
// The player and player state constraints and the setSrc call follow getPlayerAndState and doTwitchPlayerTask there;
// Purple only does the soft reload (no new player instance, no new access token).
//
// MIT License (TwitchAdSolutions: pixeltris/TwitchAdSolutions and its fork ryanbr/TwitchAdSolutions)
//
// Copyright (c) 2020-present TwitchAdSolutions Contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

type PageDocument = { querySelector: (selector: string) => any; querySelectorAll?: (selector: string) => ArrayLike<any> };
type PageStorage = { getItem?: (key: string) => string | null; setItem: (key: string, value: string) => void };

// whether a saved video-quality names a fixed quality: under Auto Twitch saves {"default":"auto"}; missing or unreadable
// is not fixed (the reference script's isFixedQualityPreference, issue #342, reimplemented)
export function isFixedQuality(saved: string | null | undefined): boolean {
  if (typeof saved !== "string" || !saved) return false;
  try {
    const parsed = JSON.parse(saved);
    const group = parsed && typeof parsed === "object" ? parsed.default : parsed;
    return typeof group === "string" && group.trim() !== "" && group.trim().toLowerCase() !== "auto";
  } catch {
    return false;
  }
}

function findReactNode(root: any, constraint: (node: any) => any): any {
  if (root.stateNode && constraint(root.stateNode)) {
    return root.stateNode;
  }
  let node = root.child;
  while (node) {
    const result = findReactNode(node, constraint);
    if (result) {
      return result;
    }
    node = node.sibling;
  }
  return null;
}

function findReactRootNode(doc: PageDocument): any {
  let reactRootNode = null;
  const rootNode = doc.querySelector("#root");
  if (rootNode && rootNode._reactRootContainer && rootNode._reactRootContainer._internalRoot && rootNode._reactRootContainer._internalRoot.current) {
    reactRootNode = rootNode._reactRootContainer._internalRoot.current;
  }
  if (reactRootNode == null && rootNode != null) {
    const containerName = Object.keys(rootNode).find((x) => x.startsWith("__reactContainer") || x.startsWith("__reactFiber"));
    if (containerName != null) {
      reactRootNode = rootNode[containerName];
    }
  }
  return reactRootNode;
}

// true when the player state was found and setSrc ran; false otherwise, and the caller falls back to pause/play (E6)
export function reloadTwitchPlayer(doc: PageDocument = document, storage?: PageStorage): boolean {
  try {
    const root = findReactRootNode(doc);
    if (!root) return false;
    const playerState = findReactNode(root, (node) => node.setSrc && node.setInitialPlaybackSettings);
    if (!playerState) return false;
    const holder = findReactNode(root, (node) => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
    const instance = holder?.props?.mediaPlayerInstance;
    const player = instance?.playerInstance ?? instance;
    // the player reads its quality from this key when it loads again (Brave writes it the same way); only over a fixed
    // quality the viewer chose: over Auto the rendition Auto had picked stayed for the rest of the session (the
    // reference script's issue #342)
    const group = player?.core?.state?.quality?.group;
    const store = storage ?? globalThis.localStorage;
    if (group && isFixedQuality(store?.getItem?.("video-quality"))) store?.setItem("video-quality", JSON.stringify({ default: group }));
    playerState.setSrc({ isNewMediaPlayerInstance: false, refreshAccessToken: false });
    player?.play?.()?.catch?.(() => {});
    return true;
  } catch {
    return false;
  }
}

// F-57 (T-858): the Twitch player's own state ("Playing", "Buffering", ...) and whether it says it is paused (the player
// object reloadTwitchPlayer finds; the reference script's isPlayerBufferingPause reads the same two calls); null
// without a player
export function twitchPlayerState(doc: PageDocument = document): { state?: unknown; paused?: unknown } | null {
  try {
    const root = findReactRootNode(doc);
    const holder = root ? findReactNode(root, (node) => node.setPlayerActive && node.props && node.props.mediaPlayerInstance) : null;
    const instance = holder?.props?.mediaPlayerInstance;
    const player = instance?.playerInstance ?? instance;
    if (!player) return null;
    return { state: typeof player.getState === "function" ? player.getState() : undefined, paused: typeof player.isPaused === "function" ? player.isPaused() : undefined };
  } catch {
    return null;
  }
}

// F-36 (T-841): the Twitch player's pause and play from the page, for a player that holds media and does not play it
// (the lookup is reloadTwitchPlayer's; Brave's scriptlet pauses and plays this object in doTwitchPlayerTask). true when
// the player was found and both calls ran.
export function pausePlayTwitchPlayer(doc: PageDocument = document): boolean {
  try {
    const root = findReactRootNode(doc);
    if (!root) return false;
    const holder = findReactNode(root, (node) => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
    const instance = holder?.props?.mediaPlayerInstance;
    const player = instance?.playerInstance ?? instance;
    if (typeof player?.pause !== "function" || typeof player?.play !== "function") return false;
    player.pause();
    player.play()?.catch?.(() => {});
    return true;
  } catch {
    return false;
  }
}

// F-44 to F-48 (T-851, T-852): the Twitch player's <video> (getHTMLVideoElement of the player the lookup above finds),
// else the first <video> that plays a blob: URL (MediaSource), else null. The element found is kept while it is in the
// document, so the React tree is not walked at every tick.
export function createPlayerVideo(doc: PageDocument = document): () => any {
  let kept: any = null;
  return () => {
    if (kept?.isConnected) return kept;
    kept = null;
    try {
      const root = findReactRootNode(doc);
      const holder = root ? findReactNode(root, (node) => node.setPlayerActive && node.props && node.props.mediaPlayerInstance) : null;
      const instance = holder?.props?.mediaPlayerInstance;
      const player = instance?.playerInstance ?? instance;
      kept = player?.getHTMLVideoElement?.() ?? null;
    } catch {
      kept = null;
    }
    if (!kept) {
      try {
        kept = Array.from(doc.querySelectorAll?.("video") ?? []).find((video: any) => String(video.currentSrc ?? "").startsWith("blob:")) ?? null;
      } catch {
        kept = null;
      }
    }
    return kept;
  };
}
