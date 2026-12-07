// F-49, F-50 (T-853): what the playlist given to the player still says of an ad, edited line by line (rule 3): the
// client-side ad slot's DATERANGE removed, the ad's URLs and verification beacons emptied.
//
// The behavior of the reference script (removeClientSideAdSlotMarkers, from GosuDRM/TTV-AB, #108; the
// TwitchAdUrlRewriteRegex rewrite and the ADVERIFICATIONS replacement in processM3U8),
// reimplemented, no code copied (docs/research.md).
// - A twitch-maf-ad DATERANGE cues the ad format that shrinks the stream into a corner beside an ad area; the Twitch
//   player shrinks it for the slot's length even when the ad request is answered empty (F-04).
// - A stitched ad's DATERANGE carries the ad's click-through and tracking URLs (X-TV-TWITCH-AD-...-URL, -URLS) and
//   its verification vendors and beacons (base64 JSON in ...ADVERIFICATIONS): the URLs become https://twitch.tv, the
//   verifications an empty list, as base64 of {"Verification":[]}, so a reader that decodes it gets valid input.
// A playlist without those lines comes back as the same text.
export const EMPTY_VERIFICATIONS = "eyJWZXJpZmljYXRpb24iOltdfQ==";
export const AD_URL_TARGET = "https://twitch.tv";
const AD_URL = /(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")/g;
const VERIFICATIONS = /([A-Z0-9-]*ADVERIFICATIONS=")[^"]*(")/g;
const DATERANGE = "#EXT-X-DATERANGE:";
const SLOT = 'CLASS="twitch-maf-ad"';

export function scrubAdMarkup(text: string, options: { slots: boolean; urls: boolean }): string {
  if (!options.slots && !options.urls) return text;
  if (!text.includes("twitch-maf-ad") && !text.includes("X-TV-TWITCH-AD") && !text.includes("ADVERIFICATIONS=")) return text;
  // media playlists only: a master's DATERANGE lines are session data
  if (!text.includes("#EXTINF:") || text.includes("#EXT-X-STREAM-INF")) return text;
  let changed = false;
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trimStart().startsWith(DATERANGE)) {
      out.push(raw);
      continue;
    }
    if (options.slots && raw.includes(SLOT)) {
      changed = true;
      continue;
    }
    const edited = options.urls ? raw.replace(AD_URL, `$1${AD_URL_TARGET}$2`).replace(VERIFICATIONS, `$1${EMPTY_VERIFICATIONS}$2`) : raw;
    if (edited !== raw) changed = true;
    out.push(edited);
  }
  return changed ? out.join("\n") : text;
}
