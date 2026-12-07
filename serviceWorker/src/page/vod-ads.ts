// F-47 (T-852): on a video on demand page (a past broadcast, a highlight, an upload), the page's requests to Twitch's
// ad server and to Amazon's are answered in the page as F-04 answers edge.ads.twitch.tv.
//
// The behavior of the reference script (shouldBlockVodAdRequest, #265), reimplemented, no code copied
// (docs/research.md): the reference script rejects those requests; Purple gives them F-04's empty 200. Twitch is a
// single page app, so the path is read at each request. A video on demand has no worker playlist for Purple to edit
// (Purple's worker handles live streams only).
export const VOD_PATH = /^\/(videos\/\d+|[^/]+\/v\/\d+)/;
const AD_HOSTS = [/(^|\.)edge\.ads\.twitch\.tv$/, /(^|\.)amazon-adsystem\.com$/];

export const isVodPage = (pathname: string) => VOD_PATH.test(pathname);

// A request to an ad host (by host, never a substring of the URL) from a video on demand page
export function isVodAdRequest(url: string, pathname: string): boolean {
  if (!isVodPage(pathname)) return false;
  try {
    const host = new URL(url, "https://www.twitch.tv/").hostname.toLowerCase();
    return AD_HOSTS.some((pattern) => pattern.test(host));
  } catch {
    return false;
  }
}
