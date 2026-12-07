# The ad block held after a stitched break (T-849)

Date: 2026-12-06. Source: the media playlists Twitch sent in the level 3 recordings of 2026-11-20 to 2026-12-06
(`serverTexts.jsonl` in each session directory under `~/purple-recordings/`, the `sim/` runs left out): 41 recordings,
logged in and out, Firefox 157 and 161, record mode and with Purple. Probe:

```
python docs/findings/probes/held_block_probe.py ~/purple-recordings --fixture <dir>
```

Per media playlist URL, a run is the polls whose first segment is an ad segment and whose stitched ads are over: a
`twitch-stream-source` `DATERANGE` with `X-TV-TWITCH-STREAM-SOURCE="live"` that starts after the last
`twitch-stitched-ad` `START-DATE` (the live marker). A run of 8 polls or more is counted as a break.

## Shape

On one break (`t846-a`, 1 s live segments, 16 ad segments of 2 s):

- The ad was announced at `MEDIA-SEQUENCE` 36866 and the sequence moved one per poll to 36895, the first ad segment.
- From the next poll the live marker was in and `MEDIA-SEQUENCE` stayed at 36895 for 31 polls (30 s), the 16 ad segments
  at the front and one live segment more behind them at each poll, after a `DISCONTINUITY` and
  `EXT-X-TWITCH-LIVE-SEQUENCE:36925`.
- The live marker's `START-DATE` is the first live segment's `PROGRAM-DATE-TIME` (`09:03:39.035Z` both).

The first playlist after the block (`MEDIA-SEQUENCE` 37003 on that break, recorded 92 s later) has
`EXT-X-TWITCH-LIVE-SEQUENCE` in the header, no `DISCONTINUITY`, the live source `DATERANGE` and no
`twitch-stitched-ad`, `twitch-ad-quartile` or ad source `DATERANGE`. `EXT-X-TWITCH-ELAPSED-SECS` grew by the seconds of
the segments dropped: 36933.233 + 30.234 (the ads) + 92 (live) = 37055.467, the value in the playlist.

## Results

| Measure | Value |
| --- | --- |
| Breaks | 146 in 40 sessions |
| Block in the window after the live marker | 14.3 to 38.2 s; 10th percentile 27.4, median 29.9, 90th percentile 31.0 |
| Second live segment after the block, from the marker | median 4.0 s, 90th percentile 6.1, max 19.8 |
| Live segments behind the block at its last poll | median 15 |
| Breaks whose first playlist after the block was recorded with segments in common with the last held one | 12 |
| Those common segments under the same number in both | 89 of 89 |

The fixture pair (`media-held-block.m3u8`, `media-after-release.m3u8`, from `f35-out-off`, 2026-11-28, logged out):
the held poll had `MEDIA-SEQUENCE` 50, 16 ad segments (30.231 s), the first live segment numbered 66 with live number
13837; Twitch's next poll had `MEDIA-SEQUENCE` 67 with live number 13838 in the header and `EXT-X-TWITCH-ELAPSED-SECS`
27676.462 (27644.231 + 30.231 + 2).

## Use

- F-38 (`earlyAdRelease`, default on): from the poll with 2 live segments behind the block, Purple gives the player the
  playlist Twitch gives after the block. The reference script does the same (`EarlyAdRelease`, on by default) and drops
  `EXT-X-TWITCH-LIVE-SEQUENCE` from the kept part; Purple moves it to the header as Twitch does, for F-23, F-27 and
  F-28, which read it.
- F-39 (`liveMarkerBreakEnd`, default on): the break's state ends at that poll.
- Server behavior B-066.

## Open

- How the player takes the switch from a backup (numbered by F-23) or from blank segments to the released playlist,
  on twitch.tv: soak with the T-847 measures.
