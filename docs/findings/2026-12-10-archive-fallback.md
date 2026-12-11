# Live archive as a playlist without ads (T-869, F-62)

2026-12-10. A live channel's archive (the VOD Twitch records during the broadcast) read from outside the browser, then
served by Purple to the Twitch player through breaks on twitch.tv.

## Setup

- `probes/archive_lag_probe.py`: Python, no browser, logged out (the web Client-ID header alone), IPv4. Per live channel
  (the directory's top 30 and the top streams of its top 30 categories, 217 channels, 06:17 UTC): the newest archive
  (GQL `user.videos(first: 1, type: ARCHIVE, sort: TIME)`), a `videoPlaybackAccessToken` (the persisted
  `PlaybackAccessToken` query with `isVod`), the usher master `/vod/<id>.m3u8`, and the media playlist of the variant
  that matches the live one, read at the same moment as the live media playlist (a `site` token).
- `probes/archive_align_probe.py`: on 40 channels (06:35 UTC), the newest live segment whose start falls inside an archive
  segment, both downloaded with their `EXT-X-MAP`, the first video packet's timestamp read with ffprobe. Each
  segment's elapsed time: `EXT-X-TWITCH-ELAPSED-SECS` plus the `EXTINF` before it (the archive's playlist starts at 0).
- `probes/archive_fallback_probe.py`: level 3, Firefox 161 headless, a new logged-out profile per load, Purple's build
  with F-62, on channels whose archive was being recorded. Every second: the `<video>` (time, frames, buffered ranges),
  each SourceBuffer's ranges, Purple's events, the player's content gate.

## Archive of a live broadcast

| Item | Value |
| --- | --- |
| Newest archive of 217 live channels | 155 `RECORDING`, 24 `RECORDED` (a past broadcast's), 38 none |
| Of the 155 | 145 VOD tokens; masters: 123 answered 200, 10 answered 403, 22 failed or gave none |
| Media playlist | `#EXT-X-PLAYLIST-TYPE:EVENT`, `EXT-X-MEDIA-SEQUENCE:0`, `EXT-X-TWITCH-ELAPSED-SECS:0.000`, `EXT-X-TWITCH-TOTAL-SECS`, every segment of the broadcast, `index-dvr.m3u8` on a cloudfront.net host |
| Segments | 10 s (`EXTINF:10.000`, some 10.016 to 10.45), `EXT-X-TARGETDURATION` 10 to 13; TS with `EXT-X-VERSION:3`, fMP4 with `EXT-X-VERSION:6` and `EXT-X-MAP:URI="init-0.mp4"`; `PROGRAM-DATE-TIME` on some |
| Variants | the live master's qualities (the source as `chunked` or by name), `audio_only`; codecs equal to the live variant's on 121 of 121 channels; container equal on 121 (TS 100, fMP4 21) |
| Ads | no `twitch-stitched-ad` line and no ad segment on any of 121 archive playlists; 23 of the live playlists read at the same moment listed a preroll |
| Newest segment's end behind the live playlist's | median 4 s, −2.3 to 10 s (56 channels with `PROGRAM-DATE-TIME` in both) |

## Timeline shared with the live stream

| Item | Value |
| --- | --- |
| Channels compared | 22 (14 TS, 8 fMP4); of the other 18, 7 had a past broadcast's archive and 9 a live playlist with a preroll |
| First video timestamp minus the segment's elapsed time, live minus archive | 0.000 s on 22 of 22 |
| `PROGRAM-DATE-TIME` minus elapsed time, live minus archive | 0.000 s on 10, −0.001 s on 1 (the 11 with both) |
| Live newest elapsed minus archive newest elapsed | −2 to 8 s |

The live playlist's elapsed time and the archive's index give the same moment of the stream, and both segments carry
the same timestamps.

## Level 2 in sim/

L2-25 (`sim/scenarios/l2-25-archive-in-break.json`, `e2e/scenarios/l2_25.py`), Brave 158, Purple's defaults: a 60 s
midroll on every token and on every token asked inside it, the channel's archive recording 2 stream segments (4 s)
behind the clock, in 10 s segments made of five of the stream's files.

| Item | Defaults | `archiveFallback` off |
| --- | --- | --- |
| Archive found at the usher request | yes | not looked up |
| Seconds of the 60 s break the video moved | 60 | 1 |
| Longest run the video stood still in the break | 0 s | 58 s |
| Blank segments listed | 0 | 30 |
| Restarts | 1 into the archive at the break's first poll, 1 out of it when the page's playlist was clean | - |
| Archive reads | 10 playlist reads, 8 segments (the first at 360p, then 720p) | - |
| Backup tokens | 34 | 33 |

On the archive the player's buffer was 19 to 24 s (2 to 3 s on the live playlist); its time started again from 0 at
each restart.

## Level 3 on twitch.tv

2026-12-10, 03:50 to 05:10 local time, `probes/archive_fallback_probe.py`, 240 s per load on channels whose archive was
`RECORDING`, a new profile per load. Modes: `archive-only` (no backup type, `archiveFallback` on), `blank` (no backup
type, `archiveFallback` off: blank segments, F-14), `default` (Purple's defaults). Logged in: a copy of the logged-in
Firefox profile per load. The runs stopped at 05:10 with the session that drove them; 55 loads were recorded.

| Run | Loads | Loads with a break | Breaks served by the archive |
| --- | --- | --- | --- |
| `archive-only`, Firefox 161, logged out | 16 | 6 | 6 |
| `archive-only`, Brave 158, logged out | 9 | 3 | 2 (the third channel's archive master answered 403) |
| `blank`, Firefox 161, logged out | 9 | 3 | - |
| `default`, Firefox 161, logged out | 9 | 5 | 5 (every backup type listed the ad) |
| `default`, Firefox 161, logged in | 12 | 1 | 0 (a `picture-by-picture` backup was clean) |

Breaks served by the archive (13), seconds the video's time moved out of the seconds on the archive:

| Channel | Run | Moved | Longest still | Before the archive |
| --- | --- | --- | --- | --- |
| /channel-by | `archive-only`, Brave | 147 of 148 | 0 s | 1 s |
| /channel-bz | `archive-only`, Brave | 66 of 68 | 1 s | 1 s |
| /channel-ca | `archive-only`, Firefox | 88 of 89 | 0 s | 2 s |
| /channel-cb | `archive-only`, Firefox | 42 of 44 | 1 s | 3 s |
| /channel-b | `archive-only`, Firefox | 106 of 108, 76 of 76 (two loads) | 1 s | 0 s |
| /channel-cc | `archive-only`, Firefox | 43 of 46 | 2 s | 1 s |
| /channel-cd | `archive-only`, Firefox | 31 of 32 | 0 s | 3 s |
| /channel-ce | `default`, Firefox | 29 of 31 | 2 s | 4 s |
| /channel-cf | `default`, Firefox | 60 of 61 | 0 s | 4 s |
| /channel-cg | `default`, Firefox | 29 of 31 | 1 s | 2 s |
| /channel-ch | `default`, Firefox | 32 of 34 | 2 s | 3 s |
| /channel-b | `default`, Firefox | 105 of 107 | 1 s | 2 s |

"Before the archive": seconds from Purple's first poll with the ad to the player's restart into the archive. On a
break at the load the player started on the archive (no restart into it). Every break served by the archive ended
with a restart out of it, and the video played after it on every load (22 to 202 s sampled after the break). No
player error and no content gate on any load.

Breaks with blank segments, for comparison:

| Channel | Run | Seconds the video stood still |
| --- | --- | --- |
| /channel-ci | `blank`, Firefox | 91 of 93 |
| /channel-cj | `blank`, Firefox | 31 of 31 |
| /channel-cc | `blank`, Firefox | 45 of 45 |
| /channel-ck | `archive-only`, Brave: the archive master answered 403 | 94 of 96 |

/channel-ck's archive was `RECORDING` and its VOD token was given, but usher answered 403 for its master, as for 10 of
the 133 masters asked on 2026-12-10 outside the browser. Purple's lookup gave none (`archiveFound` with `ok: false`)
and the break got blank segments.

On the archive the player's buffer reached about 20 s and the stream ran about 25 s behind the live edge; after the
restart out of it the latency went back to the live playlist's.
