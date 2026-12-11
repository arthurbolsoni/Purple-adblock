import type { WorkerContext } from "../../scope";
import { GQL_URL } from "./page-gql";

// Hash and platform variable as used by Brave's Twitch scriptlet (https://github.com/brave/adblock-resources);
// behavior reimplemented, no code copied (docs/research.md). The query is Purple 2.6.7's template with $platform.
const PLAYBACK_ACCESS_TOKEN_HASH = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
const PLAYBACK_ACCESS_TOKEN_QUERY =
    'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature __typename } videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature __typename }}';

type Access = { token: string; signature: string };

// F-08 (T-404): the usher URL of a backup. With the page's own usher request: its path (v1 or v2) and its parameters,
// in their order and as written, with token, sig and p replaced (added when missing); token and sig go through
// encodeURIComponent. Without it, Purple's parameters on the v1 path. Behavior described by Brave's scriptlet, no code
// copied (docs/research.md).
export function usherUrl(channelName: string, access: Access, original?: string): string {
  const replaced: Record<string, string> = {
    token: encodeURIComponent(access.token),
    sig: encodeURIComponent(access.signature),
    p: String(Math.floor(Math.random() * 1e7)),
  };
  if (original) {
    try {
      const url = new URL(original);
      const path = url.pathname.startsWith("/api/v2/") ? "/api/v2/channel/hls/" : "/api/channel/hls/";
      const seen = new Set<string>();
      const params = url.search
        .slice(1)
        .split("&")
        .filter(Boolean)
        .map((pair) => {
          const name = decodeURIComponent(pair.split("=")[0]);
          if (!(name in replaced)) return pair;
          seen.add(name);
          return `${name}=${replaced[name]}`;
        });
      for (const name of Object.keys(replaced)) if (!seen.has(name)) params.push(`${name}=${replaced[name]}`);
      return `https://usher.ttvnw.net${path}${encodeURIComponent(channelName)}.m3u8?${params.join("&")}`;
    } catch {
      // not a URL: Purple's parameters below
    }
  }
  return (
    "https://usher.ttvnw.net/api/channel/hls/" + channelName + ".m3u8?" +
    "allow_source=true&fast_bread=true&p=" + replaced.p +
    "&player_backend=mediaplayer&playlist_include_framerate=true&reassignments_supported=false&sig=" + replaced.sig +
    "&supported_codecs=avc1&token=" + replaced.token
  );
}

// F-62 (T-869): the usher URL of a live channel's archive (its VOD while Twitch records it): /vod/<id>.m3u8 with the
// parameters the archive probe used (docs/findings/probes/archive_align_probe.py) and the codecs the page asks for
export function vodUsherUrl(vodID: string, access: Access, original?: string): string {
  let codecs = "avc1";
  try {
    if (original) codecs = new URL(original).searchParams.get("supported_codecs") || codecs;
  } catch {
    // not a URL: avc1
  }
  const params = [
    "allow_source=true",
    "allow_audio_only=true",
    `p=${Math.floor(Math.random() * 1e7)}`,
    "platform=web",
    "player_backend=mediaplayer",
    "playlist_include_framerate=true",
    `supported_codecs=${encodeURIComponent(codecs)}`,
    `sig=${encodeURIComponent(access.signature)}`,
    `token=${encodeURIComponent(access.token)}`,
  ];
  return `https://usher.ttvnw.net/vod/${encodeURIComponent(vodID)}.m3u8?${params.join("&")}`;
}

export class TwitchService {
    constructor(private readonly scope: WorkerContext) { }

    // PlaybackAccessToken (F-07): the persisted query first; PersistedQueryNotFound or no token in the answer
    // retries once with the full query. `platform` is "android" for autoplay (F-09).
    // F-31 (T-606): a request without an integrity token, and one that gives no token (with the HTTP status of the last
    // answer, 0 when none came), are told to the page's diagnostic log
    // `named` (F-35): the backup type the request is for in the diagnostic log, when it is not the playerType alone
    // (site@android asks for site with platform android). `anonymous` (F-41): without the page's Authorization header
    async playbackAccessToken(channelName: string, playerType: string, integrityToken: string, platform = "web", named = playerType, anonymous = false): Promise<{ token: string; signature: string }> {
        if (!(integrityToken || this.scope.gqlHeaders?.["Client-Integrity"])) this.failed(channelName, "integrity", 0, named);
        const variables = { isLive: true, login: channelName, isVod: false, vodID: "", playerType, platform };
        const seen = { status: 0 };
        try {
            const persisted = await this.gql({
                operationName: "PlaybackAccessToken",
                variables,
                extensions: { persistedQuery: { version: 1, sha256Hash: PLAYBACK_ACCESS_TOKEN_HASH } },
            }, integrityToken, seen, anonymous);
            if (persisted) return persisted;

            const full = await this.gql({ operationName: "PlaybackAccessToken_Template", query: PLAYBACK_ACCESS_TOKEN_QUERY, variables }, integrityToken, seen, anonymous);
            if (full) return full;
        } catch (e) {
            this.failed(channelName, "token", seen.status, named);
            throw e;
        }
        this.failed(channelName, "token", seen.status, named);
        throw new Error(`PlaybackAccessToken: no token for ${named}`);
    }

    // the token from either answer shape: { data: { streamPlaybackAccessToken } } or { streamPlaybackAccessToken } (embed).
    // T-401 (F-05): with the headers of the page's GQL requests (device id, Authorization, client version and session)
    // `seen.status`: the answer's HTTP status (F-31)
    // `anonymous` (F-41): the page's headers but Authorization
    // F-62: the archive's token comes as videoPlaybackAccessToken
    private async gql(body: object, integrityToken: string, seen = { status: 0 }, anonymous = false): Promise<{ token: string; signature: string } | null> {
        const answer = await this.gqlAnswer(body, integrityToken, seen, anonymous);
        const access = answer?.data?.streamPlaybackAccessToken ?? answer?.streamPlaybackAccessToken ?? answer?.data?.videoPlaybackAccessToken;
        return access?.value && access?.signature ? { token: access.value, signature: access.signature } : null;
    }

    private async gqlAnswer(body: object, integrityToken: string, seen = { status: 0 }, anonymous = false): Promise<any> {
        // T-402 (F-06): executed by the page when it offers its bridge, else by the worker
        const page = this.scope.gqlHeaders ?? {};
        const headers: Record<string, string> = { ...page, "Host": "gql.twitch.tv", "Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko", "Client-Integrity": integrityToken || page["Client-Integrity"] || "" };
        if (anonymous) for (const name of Object.keys(headers)) if (name.toLowerCase() === "authorization") delete headers[name];
        seen.status = 0;
        const response = this.scope.pageGql
            ? await this.scope.pageGql.request(JSON.stringify(body), headers)
            : await this.scope.request(GQL_URL, { method: "POST", headers, body: JSON.stringify(body) });
        seen.status = typeof response?.status === "number" ? response.status : 0;
        return response.json();
    }

    // F-62 (T-869): the id of the channel's newest archive while Twitch records it (status RECORDING); null otherwise
    // (the channel keeps no VODs, or its newest archive is a past broadcast's)
    async liveArchive(channelName: string, integrityToken: string): Promise<string | null> {
        const query = `query { user(login: ${JSON.stringify(channelName)}) { videos(first: 1, type: ARCHIVE, sort: TIME) { edges { node { id status } } } } }`;
        const answer = await this.gqlAnswer({ query }, integrityToken);
        const node = answer?.data?.user?.videos?.edges?.[0]?.node;
        return node?.status === "RECORDING" && node?.id ? String(node.id) : null;
    }

    // F-62: the archive's access token: PlaybackAccessToken with isVod (the persisted query first, then the full one)
    async vodAccessToken(vodID: string, integrityToken: string): Promise<Access> {
        const variables = { isLive: false, login: "", isVod: true, vodID, playerType: "site", platform: "web" };
        const persisted = await this.gql({ operationName: "PlaybackAccessToken", variables, extensions: { persistedQuery: { version: 1, sha256Hash: PLAYBACK_ACCESS_TOKEN_HASH } } }, integrityToken);
        if (persisted) return persisted;
        const full = await this.gql({ operationName: "PlaybackAccessToken_Template", query: PLAYBACK_ACCESS_TOKEN_QUERY, variables }, integrityToken);
        if (full) return full;
        throw new Error("PlaybackAccessToken: no token for the archive");
    }

    // F-62: the archive's master; `original`: the page's usher request (its codecs)
    async getVodM3U8(vodID: string, access: Access, original?: string): Promise<string> {
        const response = await this.scope.request(vodUsherUrl(vodID, access, original));
        if (!response.ok) throw new Error(`archive master: status ${response.status}`);
        return response.text();
    }

    // `original`: the page's usher request for the channel (F-08). F-31: a failed one (its HTTP status, 0 for a network
    // error) is told to the page's diagnostic log, with the backup type it was for
    async getM3U8(channelName: string, playbackAccessToken: Access, original?: string, playerType?: string): Promise<string> {
        let response: Response;
        try {
            response = await this.scope.request(usherUrl(channelName, playbackAccessToken, original));
        } catch (e) {
            this.failed(channelName, "usher", 0, playerType);
            throw e;
        }
        if (!response.ok) this.failed(channelName, "usher", response.status, playerType);
        return response.text();
    }

    private failed(channel: string, what: "token" | "usher" | "integrity", status: number, playerType?: string) {
        try {
            this.scope.emit?.({ type: "requestFailed", channel, what, status, ...(playerType ? { playerType } : {}) });
        } catch {
            // the diagnostic log is not worth a backup
        }
    }
}