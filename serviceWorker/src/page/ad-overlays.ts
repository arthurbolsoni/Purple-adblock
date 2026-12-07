// F-48 (T-852): Twitch's stream display ad and the video ads it plays outside the player are hidden; the video ads are
// also muted and paused.
//
// The behavior of the reference script (hideTwitchAdOverlays and getIndependentVideoAdLabel: #249, after
// GosuDRM/TTV-AB), reimplemented, no code copied (docs/research.md).
// The stream display ad is the [data-test-selector="sda-wrapper"] element. The video ads beside the player and in the
// chat come outside the playlist: a <video> other than the player's whose source is on Amazon's ad CDN
// (media-amazon.com), or whose source is not Twitch's and that is labeled as an ad ("video advertisement", "this
// advertisement...", or a hidden sibling named by aria-labelledby). The player's own <video> plays a blob: URL
// (MediaSource) and is never one of them. A <video> Twitch hands other content again is shown and unmuted.
export const SDA_SELECTOR = '[data-test-selector="sda-wrapper"]';
export const TICK_MS = 600;
// the data attributes marking what Purple hid
export const SDA_MARK = "purpleHidden";
export const VIDEO_MARK = "purpleAdHidden";

type Element_ = {
  dataset: Record<string, string | undefined>;
  style: { setProperty(name: string, value: string, priority?: string): void; removeProperty(name: string): void };
};
export type OverlayVideo = Element_ & {
  currentSrc?: string;
  muted?: boolean;
  paused?: boolean;
  pause?: () => void;
  getAttribute(name: string): string | null;
  getElementsByTagName?: (tag: string) => ArrayLike<{ getAttribute(name: string): string | null }>;
  parentElement?: { children: ArrayLike<{ id?: string; hidden?: boolean }> } | null;
};
type PageDocument = { querySelectorAll(selector: string): ArrayLike<any>; location?: { href: string } };

const TWITCH_HOSTS = [/(^|\.)twitch\.tv$/, /\.ttvnw\.net$/, /\.twitchcdn\.net$/, /\.jtvnw\.net$/];
const AD_CDN = /(^|\.)media-amazon\.com$/;

// the ad label of a <video>: its aria-label, or a hidden sibling its aria-labelledby names; "" without one
export function adLabel(video: OverlayVideo): string {
  const label = (video.getAttribute("aria-label") ?? "").trim().toLowerCase();
  if (label === "video advertisement" || label.startsWith("this advertisement")) return label;
  const id = video.getAttribute("aria-labelledby");
  const siblings = video.parentElement?.children;
  if (!id || !siblings) return "";
  for (let i = 0; i < siblings.length; i++) {
    const sibling = siblings[i];
    if (sibling !== (video as unknown) && sibling.id === id && sibling.hidden) return `labelledby=${id}`;
  }
  return "";
}

// Whether a <video> is one of Twitch's video ads outside the player. `primary`: the player's <video>, when known.
export function isAdVideo(video: OverlayVideo, primary: unknown, base = "https://www.twitch.tv/"): boolean {
  if (video === primary) return false;
  const current = video.currentSrc ?? "";
  const attribute = video.getAttribute("src");
  if (current.startsWith("blob:") && !attribute) return false;
  const sources = [current, attribute];
  if (!current && !attribute) {
    const children = video.getElementsByTagName?.("source") ?? [];
    for (let i = 0; i < children.length; i++) sources.push(children[i].getAttribute("src"));
  }
  let firstHost = "";
  for (const source of sources) {
    if (!source || source.startsWith("blob:")) continue;
    let host: string;
    try {
      host = new URL(source, base).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (AD_CDN.test(host)) return true;
    firstHost ||= host;
  }
  if (!firstHost || TWITCH_HOSTS.some((pattern) => pattern.test(firstHost))) return false;
  // the label alone only for an element known not to be the player's: with no player known, one hidden already
  return adLabel(video) !== "" && (primary != null || video.dataset[VIDEO_MARK] === "1");
}

// One pass over the page: hides what is an ad (again, when a render dropped the style), shows a <video> that is no
// longer one. With `enabled` false, shows everything Purple hid. Returns the elements hidden for the first time.
export function hideAdOverlays(doc: PageDocument, primary: unknown, enabled = true): { sda: number; videos: OverlayVideo[] } {
  const found = { sda: 0, videos: [] as OverlayVideo[] };
  const base = doc.location?.href ?? "https://www.twitch.tv/";
  for (const element of Array.from(doc.querySelectorAll(SDA_SELECTOR)) as Element_[]) {
    if (!enabled) {
      if (element.dataset[SDA_MARK] != null) {
        delete element.dataset[SDA_MARK];
        element.style.removeProperty("display");
      }
      continue;
    }
    if (element.dataset[SDA_MARK] == null) found.sda++;
    element.dataset[SDA_MARK] = "1";
    element.style.setProperty("display", "none", "important");
  }
  for (const video of Array.from(doc.querySelectorAll("video")) as OverlayVideo[]) {
    let ad = false;
    try {
      ad = enabled && isAdVideo(video, primary, base);
    } catch {
      ad = false;
    }
    if (ad) {
      // a <video> with display none still plays its sound
      video.style.setProperty("display", "none", "important");
      try {
        video.muted = true;
        if (!video.paused) video.pause?.();
      } catch {
        // hidden is enough
      }
      if (video.dataset[VIDEO_MARK] !== "1") found.videos.push(video);
      video.dataset[VIDEO_MARK] = "1";
    } else if (video.dataset[VIDEO_MARK] === "1") {
      delete video.dataset[VIDEO_MARK];
      video.style.removeProperty("display");
      try {
        video.muted = false;
      } catch {
        // shown is enough
      }
    }
  }
  return found;
}

// Runs hideAdOverlays every TICK_MS. `hidden`: what was hidden for the first time. false without timers or a document.
export function installAdOverlayHiding(
  deps: { document?: PageDocument; timers?: { setInterval(run: () => void, ms: number): unknown } },
  primary: () => unknown,
  enabled: () => boolean,
  hidden: (found: { sda: number; videos: OverlayVideo[] }) => void,
): boolean {
  const timers = deps.timers;
  if (typeof timers?.setInterval !== "function" || !deps.document) return false;
  // called on its object: the window's setInterval throws when called on another `this`
  timers.setInterval(() => {
    try {
      let player: unknown = null;
      try {
        player = primary();
      } catch {
        player = null;
      }
      const found = hideAdOverlays(deps.document!, player, enabled());
      if (found.sda || found.videos.length) hidden(found);
    } catch {
      // the next tick reads the page again
    }
  }, TICK_MS);
  return true;
}
