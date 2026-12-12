// The page fetch hook (E9, T-106). Only target URLs are looked at, and only through a clone of the response: the
// page always gets the original Response object, unread (CLAUDE.md rule 4). Browsers reject a body on a 204 or 304
// response, so rebuilding responses would break those requests.

import { isLogin } from "../login";
import { urlOf } from "../url";
import { isEdgeAds } from "./xhr-hook";

const INTEGRITY = { host: "gql.twitch.tv", pathname: "/integrity" };
const GQL = { host: "gql.twitch.tv", pathname: "/gql" };

// T-401 (F-05): headers of the page's GQL requests that the worker's backup token requests reuse, by the name they are
// sent under; the device id also comes as Device-ID
export const GQL_HEADERS = ["Client-Integrity", "X-Device-Id", "Authorization", "Client-Version", "Client-Session-Id"];
const ALIASES: Record<string, string[]> = { "X-Device-Id": ["Device-ID"] };

export type FetchHookHandlers = {
  // body of the page's https://gql.twitch.tv/integrity response
  onIntegrity: (body: string) => void;
  // T-401: the GQL_HEADERS known so far, each time a page GQL request changes one of them
  onGqlHeaders?: (headers: Record<string, string>) => void;
  // T-408 (F-12): while this returns true, the page's PlaybackAccessToken requests ask for a popout token
  forcePopoutToken?: () => boolean;
  // T-871 (F-63): while this returns true, a logged-out page's PlaybackAccessToken requests ask for an embed token
  // without the device id headers (in place of F-12's popout)
  embedPageToken?: () => boolean;
  // T-874 (F-64): while this and embedPageToken return true, a logged-in page's requests too (the Authorization stays)
  embedPageTokenLoggedIn?: () => boolean;
  // T-301 (F-04): requests to edge.ads.twitch.tv get an empty 200 in the page while this returns true
  blockCsai?: () => boolean;
  onCsaiBlocked?: (url: string) => void;
  // F-47 (T-852): other ad requests answered the same way (on a video on demand page, page/vod-ads.ts)
  blockAd?: (url: string) => boolean;
  onAdBlocked?: (url: string) => void;
  // T-838 (F-31): each call that reaches the hook (the page's own wrapper of fetch may call through to it)
  onCall?: () => void;
};

export { urlOf };

const isTarget = (input: RequestInfo | URL, target: { host: string; pathname: string }) => {
  try {
    const url = new URL(urlOf(input));
    return url.host === target.host && url.pathname === target.pathname;
  } catch {
    return false;
  }
};
const isIntegrity = (input: RequestInfo | URL) => isTarget(input, INTEGRITY);

// GQL_HEADERS of a request: the Request's own headers, then the init's (init wins, as in fetch)
function gqlHeaders(input: RequestInfo | URL, init?: RequestInit): Record<string, string> {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
  const found: Record<string, string> = {};
  for (const name of GQL_HEADERS) {
    const value = [name, ...(ALIASES[name] ?? [])].map((alias) => headers.get(alias)).find((v) => v);
    if (value) found[name] = value;
  }
  return found;
}

// T-408 (F-12), T-871 (F-63): a GQL body whose PlaybackAccessToken operations ask for `type` instead of their
// playerType, as Brave's scriptlet does for popout (behavior reimplemented, docs/research.md). picture-by-picture
// operations stay, for E10. The same text comes back when nothing changes or the body is not JSON.
function tokenBody(body: string, type: string): string {
  if (!body.includes("PlaybackAccessToken")) return body;
  let parsed: any;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  let changed = false;
  for (const op of Array.isArray(parsed) ? parsed : [parsed]) {
    const current = op?.variables?.playerType;
    if (!String(op?.operationName ?? "").startsWith("PlaybackAccessToken") || !current || current === type || current === "picture-by-picture") continue;
    op.variables.playerType = type;
    changed = true;
  }
  return changed ? JSON.stringify(parsed) : body;
}

export const popoutTokenBody = (body: string) => tokenBody(body, "popout");
export const embedTokenBody = (body: string) => tokenBody(body, "embed");

// T-871 (F-63): the device id headers of the page's token request; without them, and asked as embed, a logged-out
// token's session had no preroll of its own (B-074)
const DEVICE_ID_HEADERS = ["X-Device-Id", "Device-ID"];

// the request's headers (the Request's own, then the init's) without the device id ones
function withoutDeviceId(input: RequestInfo | URL, init: RequestInit): Headers {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  for (const name of DEVICE_ID_HEADERS) headers.delete(name);
  return headers;
}

function authorization(input: RequestInfo | URL, init: RequestInit): string | null {
  return new Headers(init.headers).get("Authorization") ?? (input instanceof Request ? input.headers.get("Authorization") : null);
}

export function createFetchHook(original: typeof fetch, handlers: FetchHookHandlers) {
  let known: Record<string, string> = {};
  return async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    try {
      handlers.onCall?.();
    } catch {
      // the diagnostic log is not worth a request
    }
    try {
      if (handlers.onGqlHeaders && isTarget(input, GQL)) {
        const merged = { ...known, ...gqlHeaders(input, init) };
        if (GQL_HEADERS.some((name) => merged[name] !== known[name])) {
          known = merged;
          handlers.onGqlHeaders({ ...merged });
        }
      }
    } catch {
      // a failure here must not reach the page
    }

    try {
      if (typeof init?.body === "string" && isTarget(input, GQL)) {
        const embed =
          handlers.embedPageToken?.() === true && (!isLogin(authorization(input, init)) || handlers.embedPageTokenLoggedIn?.() === true);
        if (embed) {
          const body = embedTokenBody(init.body);
          if (body !== init.body) init = { ...init, body, headers: withoutDeviceId(input, init) };
        } else if (handlers.forcePopoutToken?.()) {
          const body = popoutTokenBody(init.body);
          if (body !== init.body) init = { ...init, body };
        }
      }
    } catch {
      // the request goes as the page made it
    }

    let blocked = false;
    try {
      blocked = isEdgeAds(urlOf(input)) && (handlers.blockCsai?.() ?? false);
    } catch {
      blocked = false;
    }
    if (blocked) {
      handlers.onCsaiBlocked?.(urlOf(input));
      return new Response("", { status: 200 });
    }
    let other = false;
    try {
      other = handlers.blockAd?.(urlOf(input)) === true;
    } catch {
      other = false;
    }
    if (other) {
      try {
        handlers.onAdBlocked?.(urlOf(input));
      } catch {
        // the count is not worth the answer
      }
      return new Response("", { status: 200 });
    }

    const response = await original(input, init);
    try {
      if (isIntegrity(input)) {
        response
          .clone()
          .text()
          .then(handlers.onIntegrity)
          .catch(() => {});
      }
    } catch {
      // a failure here must not reach the page
    }
    return response;
  };
}
