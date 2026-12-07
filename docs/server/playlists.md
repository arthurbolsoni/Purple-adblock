# Playlists

## Master

Observed on 2026-10-03, one channel, logged out ([finding](../findings/2026-10-03-twitch-live-traffic.md)).

| Tag | Count | Notes |
| --- | --- | --- |
| `#EXTM3U` | 1 | |
| `#EXT-X-SESSION-DATA` | 23 | keys not recorded yet (Q-011) |
| `#EXT-X-STREAM-INF` | 5 | one per variant; URL on the next line, host `*.playlist.ttvnw.net` |

`EXT-X-MEDIA` lines and the `STREAM-INF` attributes (`BANDWIDTH`, `RESOLUTION`, `CODECS`, `VIDEO`, `FRAME-RATE`) were not recorded in this session. Purple 2.6.7's variant regex expects `NAME="<quality>",AUTO...` followed by a `https://video...m3u8` URL.

The page's master on 2026-10-08 had the same 24 `EXT-X-SESSION-DATA` keys as on 2026-10-07 ([L3 recorder](../findings/2026-10-08-l3-recorder.md)).

The order of the variants changes from one master to the next, for the page's request and for backup tokens; the first `STREAM-INF` can be any quality (B-043, 2026-10-08).

## Media

Observed tags (same session):

| Tag | Notes |
| --- | --- |
| `#EXT-X-VERSION` | |
| `#EXT-X-TARGETDURATION` | |
| `#EXT-X-MEDIA-SEQUENCE` | |
| `#EXT-X-TWITCH-ELAPSED-SECS` | Twitch-specific |
| `#EXT-X-TWITCH-TOTAL-SECS` | Twitch-specific |
| `#EXT-X-START` | |
| `#EXT-X-DATERANGE` | classes listed below |
| `#EXT-X-DISCONTINUITY` | present during the preroll |
| `#EXT-X-PROGRAM-DATE-TIME` | |
| `#EXTINF` | title `live` or `Amazon\|<id>` ([ads](ads.md#markers)) |

`DATERANGE` classes seen: `twitch-stitched-ad`, `twitch-ad-quartile` (ad), `twitch-trigger` (during ads and, since 2026-10-07, also without them, B-021), `twitch-session`, `twitch-stream-source`, `timestamp` (not ad).

Not seen in that session: `#EXT-X-TWITCH-PREFETCH`, `#EXT-X-PART`, `#EXT-X-PRELOAD-HINT`, `#EXT-X-MAP` (B-005, Q-003, Q-007). The player's parser knows `EXT-X-TWITCH-PREFETCH`, `EXT-X-TWITCH-INFO` and `EXT-X-PREFETCH` ([IVS SDK finding](../findings/2026-10-03-ivs-player-sdk.md)).

2026-10-07, 7 logged-out loads on 3 channels, no ads ([finding](../findings/2026-10-07-l3-server-observations.md)):

| Item | Value |
| --- | --- |
| Segments per poll | 14, each `#EXTINF:2.000,live` |
| `EXT-X-TARGETDURATION` | 6 |
| Tags in every load | `EXT-X-VERSION`, `EXT-X-TARGETDURATION`, `EXT-X-MEDIA-SEQUENCE`, `EXT-X-TWITCH-ELAPSED-SECS`, `EXT-X-TWITCH-TOTAL-SECS`, `EXT-X-TWITCH-LIVE-SEQUENCE`, `EXT-X-DATERANGE`, `EXT-X-PROGRAM-DATE-TIME`, `EXT-X-TWITCH-PREFETCH` (2 per poll) (B-022) |
| `EXT-X-MAP` | on the enhanced-broadcast channel only, AVC in fMP4 (B-023) |
| `DATERANGE` attributes | `timestamp`: `X-SERVER-TIME`; `twitch-session`: `X-TV-TWITCH-SESSIONID`; `twitch-stream-source`: `X-TV-TWITCH-STREAM-SOURCE`; `twitch-trigger`: `X-TV-TWITCH-TRIGGER-URL` (B-021); all with `ID`, `START-DATE`, `END-ON-NEXT` |

2026-10-07 and 08, soak sessions ([finding](../findings/2026-10-07-midroll-soak.md)): two more `DATERANGE` classes on live playlists, `twitch-maf-ad` (client-side ad slot, B-032) and `twitch-assignment` (`X-TV-TWITCH-CLUSTER`, `X-TV-TWITCH-NODE`, `X-TV-TWITCH-SERVING-ID`, no ad, B-038); `X-TV-TWITCH-STREAM-SOURCE` is `live` on live segments and the ad's title on ad segments (B-035); a playlist inside a break can hold up to 50 segments at a fixed `MEDIA-SEQUENCE` (B-034, B-039).

`EXT-X-TWITCH-PREFETCH` lines list the next segments before their `#EXTINF` lines; the player fetches the prefetch URI. On fMP4 streams the same position gets another URI when it becomes a segment line (B-046, 2026-10-08).

A backup token's media playlist came about 0.44 s after the worker asked for it (0.40 to 0.72 s, B-056); `sim/` answers media playlists after the scenario's `playlistDelayMs`.

2026-11-08, 20 logged-out loads (T-832, B-060): the page's own playlist during a break can list its ad segments first and the live ones after (39 segments: 24 ad segments, then 15 live), in a preroll and in a midroll. `EXT-X-TWITCH-LIVE-SEQUENCE` plus the index counts from the first segment, ads included, so the live number it gives the live segments after the ads is the number of ads too high: the playlist after the break gives the same segment files under the same numbers a live number 24 lower.

2026-12-06, 146 breaks in 40 level 3 sessions (T-849, B-066): after a stitched break's last ad the playlist marks itself live again with a `twitch-stream-source` `DATERANGE` whose `X-TV-TWITCH-STREAM-SOURCE` is `live` and whose `START-DATE` is the end of the ad (the first live segment's `PROGRAM-DATE-TIME`), and keeps the ad block at the front of the window, `MEDIA-SEQUENCE` frozen on its first segment, while live segments queue behind it with `EXT-X-TWITCH-LIVE-SEQUENCE` after the `DISCONTINUITY` before the first one: 14 to 38 s after the marker (median 29.9 s); the second live segment came 4 s after the marker (median). Then the block goes in one step: the live segments keep their numbers, `EXT-X-TWITCH-LIVE-SEQUENCE` is in the header, no `DISCONTINUITY`, `EXT-X-TWITCH-ELAPSED-SECS` grown by the seconds dropped, and the ad's `twitch-stitched-ad`, `twitch-ad-quartile` and ad source `DATERANGE` lines gone (`media-held-block.m3u8` and `media-after-release.m3u8` in the fixtures).

### Sequence numbers and date-time

Each token's playlist numbers the stream from its own base, a segment's `PROGRAM-DATE-TIME` minus its sequence number x 2 s. Tokens asked at the same time share it. The page token's base moves at each stitched midroll it gets; backup tokens asked before keep theirs, so they give the same moment a lower number (B-054, 2026-10-09, [finding](../findings/2026-10-09-sequence-numbering.md)). Segment date-times of two tokens can differ by a fraction of a second (`.910` and `.875` past the second on `/channel-d`). For the same segment (the same `EXT-X-TWITCH-LIVE-SEQUENCE` number) the page's playlist gave a date-time 0.07 to 1.60 s earlier than the backups' after stitched breaks (B-057, 2026-10-31, [finding](../findings/2026-10-31-same-segment-twice.md)): across tokens the live number tells the same segment, the date-time does not. On `/channel-ao` (fMP4) the page's playlist gave it 1.455 s and then 0.911 s later than the backups', and the segment's media had the same audio and video decode times (`tfdt`) on every token and in 720p60 and 360p30 (B-059, 2026-11-06, [finding](../findings/2026-11-06-fmp4-breaks-on-2.7.1.md#the-same-segment-from-every-source)).

## Segment URIs

- Absolute URLs on `*.j.cloudfront.hls.ttvnw.net`, `.ts`.
- Ad URI patterns reported by Brave's script: `/adsquared/`, `/_404/`, `/processing`. Not checked against the observed preroll yet (Q-012).
