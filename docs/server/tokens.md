# Tokens

## Request

`POST https://gql.twitch.tv/gql`, operation `PlaybackAccessToken`.

| Field | Purple 2.6.7 | Brave script (Reported) |
| --- | --- | --- |
| `sha256Hash` | `0828119ded1c13477966434e15800ff57ddacf13ba1911c129dc2200705b0712` | `ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9` (B-014) |
| `variables` | `isLive`, `login`, `isVod`, `vodID`, `playerType` | same plus `platform` (`web`, or `android` for `autoplay`) |
| Full query fallback | `PlaybackAccessToken_Template` (present, unused) | not used |

Observed on 2026-11-27 ([finding](../findings/2026-11-27-logged-in-backups.md#type-and-platform)): `platform` also takes `android` and `ios` with each of the 7 F-09 player types; the token's `platform` names the one asked, and the stream's ad segments differ with it (B-063). On 2026-12-06 they no longer differed for a logged-in viewer: only the playerType did, `picture-by-picture` with no ad segments ([finding](../findings/2026-12-06-android-backups-with-ads.md), B-064).

Observed on 2026-10-07 ([finding](../findings/2026-10-07-l3-server-observations.md#token-requests-per-player-type)): both hashes and the full query return a token for every F-09 player type; only the current hash and the full query honor `platform` (B-030). Purple sends the current hash with `platform` since T-403, and the full query (with `$platform`) when the persisted query fails or returns no token.

Observed on 2026-12-08 ([finding](../findings/2026-12-08-backup-sessions-across-reload.md)): a token asked while the page's playlist is in a stitched break is a new session with its own ad (logged out 0 of 442 clean), a kept token asked for a new master the same; a session's media playlist URL read on across the page's reload keeps what it had (B-068). On 2026-12-09 ([finding](../findings/2026-12-09-kept-backup-sessions.md)): the URLs answered for 95 minutes, a session's own preroll ran on its clock whether it was read or not, and a session left unread for 20 minutes or more often began a new preroll at its next read, none up to 10 minutes (B-071).

## Headers

| Header | Purple 2.6.7 | Brave script (Reported) |
| --- | --- | --- |
| `Client-ID` | `kimne78kx3ncx6brgo4mv6wki5h1ko` | same |
| `Client-Integrity` | from `/integrity` | from page GQL requests |
| `X-Device-Id` / `Device-ID` | not sent | from page GQL requests |
| `Authorization` | not sent | from page GQL requests |
| `Client-Version` | not sent | from page GQL requests |
| `Client-Session-Id` | not sent | from page GQL requests |

Which headers each `playerType` requires, and the error returned without them: unknown (Q-009).

The page's own GQL requests on twitch.tv, not logged in (2026-12-07, Brave 156, one load of the directory and a
channel, [finding](../findings/2026-12-07-full-round.md#the-pages-gql-authorization-when-not-logged-in)): 29 of 30
carried no `Authorization`, one carried `Authorization: undefined`; in the logged-out soaks of that day the page's
`PlaybackAccessToken` request carried the header. Logged in, the page sends `Authorization: OAuth <token>`.

The device id and the preroll (2026-12-10, Firefox 161 and Brave 158, logged out, [finding](../findings/2026-12-10-free-streams.md#part-6), B-074): on channels
that gave a preroll at every load, the page's token asked as `embed` without `X-Device-Id` and `Device-ID` gave no
preroll in 26 of 26 loads; as `embed` with them, 24 of 27 had one; as `site` or `popout`, every load had one.

## Responses

| Shape | When | Evidence |
| --- | --- | --- |
| `{ data: { streamPlaybackAccessToken: { value, signature } } }` | most player types | Purple code, Brave script |
| `{ streamPlaybackAccessToken: { value, signature } }` | seen for `embed` | Reported (B-015) |
| GQL "server error" | `embed` requested from the twitch.tv origin | Reported (B-015) |
| `PersistedQueryNotFound` | hash unknown to the server | expected GQL behavior, not observed |

`value` is a JSON string. Purple 2.6.7 logs whether it contains `"hide_ads":true`.

### Token flags

Read from the `token` parameter of the page's usher request (2026-10-07, logged out, 7 loads on 3 channels, no preroll in them; B-020, [finding](../findings/2026-10-07-l3-server-observations.md)). The recorder keeps the boolean flags and `player_type`, `platform`, `version`; ids, ip and channel are not recorded.

| Flag | Value |
| --- | --- |
| `player_type`, `platform`, `version` | `site`, `web`, `3` |
| `server_ads`, `show_ads` | `true` |
| `hide_ads`, `adblock`, `turbo`, `subscriber`, `partner`, `privileged`, `mature`, `blackout_enabled`, `ci_gb`, `extended_history_allowed` | `false` |
| `https_required` | `true` |
