# Every backup type with ads at logged-in breaks, afternoon of 2026-12-06 (T-845)

Date: 2026-12-06, 16:00 to 17:15 (UTC-3). Firefox 161.0 (Linux), record mode (no Purple), each session on a temporary
copy of the logged-in test profile (the whole profile without its saved session, as in
[T-843](2026-12-06-android-backups-with-ads.md#method)), deleted after the run. Probes:

```
python docs/findings/probes/logged_in_backups_probe.py midroll <channel> --profile login-copy --more --fresh --minutes 75 \
    --out ~/purple-recordings/2026-12-06-t845
python docs/findings/probes/bare_backups_probe.py ~/purple-recordings/2026-12-06-t845 <channels> --minutes 26
```

Six sessions at once, one channel each: four partners with few viewers (`/channel-ay`, `/channel-az`, `/channel-ba`,
`/channel-bb`) and two large channels (`/channel-bc`, `/channel-bd`). `/channel-ba` went offline at 16:28. Recordings in
`~/purple-recordings/2026-12-06-t845/`.

## Requests

- `old`: at the start of each session, one token per type and platform, 19 combinations: the 7 types of F-09, `site`
  and `picture-by-picture` with `android` and `ios`, `site` with `ps4` and `ps5`, `channel_home_live`, `dashboard`, and
  `site`, `picture-by-picture`, `autoplay` (`android`) and `site` (`ps4`) without `Authorization` (`~anon`). Each
  token's 480p media playlist read every 5 s through the session (the variant's playlist asked again if it stopped
  answering).
- `new`: the same 19 at the start of each break, read with the old ones.
- Fresh waves (`--fresh`): from the start of each break, a new token for `site`, `popout`, `autoplay`, `site` (`ps4`),
  `autoplay` without `Authorization` and `site` (`ps4`) without it, every 6 s for 8 waves; each token's playlist read
  every second, 10 times.
- `~anon` keeps the page's other GQL headers (`Client-ID`, `Client-Integrity`, `X-Device-ID`, `Client-Session-Id`,
  `Client-Version`) and the usher v2 path, as Purple asks.
- The sidecar (`bare_backups_probe.py`) asks as chardido/twizen-adblock does (`src/net/playback.ts`, 2026-11-26):
  `Client-ID` alone and the usher v1 path with `player_type`, from outside the browser. Old tokens of `site` (`ps4`),
  `autoplay` (`android`), `site` and `picture-by-picture` asked at 16:49, and fresh waves of the first three at the
  breaks the browser sessions saw after that (3 breaks).

## Breaks

11 stitched midrolls of 42 to 84 s on 5 channels (none on `/channel-bb`): `/channel-ay` 1, `/channel-az` 3,
`/channel-ba` 1, `/channel-bc` 4, `/channel-bd` 2.

| Type | `new`: breaks with only live segments at every read | `new`: reads without ads | `old`: breaks with only live segments at every read | `old`: reads without ads |
| --- | --- | --- | --- | --- |
| `site`, `popout`, `frontpage`, `mobile_web`, `embed` | 0 of 11 | 0 of 124 | 0 of 11 | 2 to 6 of 135 |
| `site@ps4`, `site@ps5`, `channel_home_live`, `dashboard` | 0 of 11 | 0 to 11 of 124 | 0 of 11 | 5 of 135 |
| `site@android`, `site@ios` | 0 of 11 | 0 of 124 | 2 and 1 of 11 | 26 and 17 of 135 |
| `picture-by-picture` | 0 of 11 | 0 of 124 | 1 of 11 | 15 of 135 |
| `picture-by-picture@android`, `@ios` | 0 of 11 | 0 of 124 | 2 and 3 of 11 | 25 and 39 of 135 |
| `autoplay` | 0 of 11 | 0 of 124 | 1 of 11 | 15 of 135 |
| `site~anon`, `picture-by-picture~anon`, `site@ps4~anon` | 0 of 11 | 6 of 124 | 0 of 11 | 9 to 10 of 135 |
| `autoplay~anon` | 0 of 11 | 6 of 124 | 8 of 11 | 102 of 135 |

## Tokens asked inside a break

- The 528 fresh-wave tokens (6 shapes, 8 waves, 11 breaks) listed ad segments from their first read, 0.6 to 1.6 s after
  the token request. No session listed a live segment before its ad.
- The sidecar's 72 fresh tokens (3 shapes, 8 waves, 3 breaks) listed them from their first read, 0.47 to 1.1 s after
  the request.

## Tokens asked before a break

- Old `autoplay` (`android`) without `Authorization`, 1 to 67 minutes old: only live segments at every read at 8 of 11
  breaks. At the other 3 it listed ad segments at every read (`/channel-ba`, 5.9 minutes old), at all but the last read
  (`/channel-bc`, 0.9 minutes old) and at the first 13 of 17 reads (`/channel-ay`, 22.8 minutes old). Its own ad
  segments came at moments the page had no break: `/channel-az` 16:34 for 69 s and 16:50 for 63 s, `/channel-bd` 16:33
  for 82 s.
- The sidecar's old tokens, 12 to 18 minutes old, listed ad segments at every read of 2 of the 3 breaks for every shape,
  and at `/channel-bc` until the last 4 or 5 reads (`site` at every read); the browser's old `autoplay~anon` had only
  live segments at the same 3 breaks.

## Against the morning

On the same profile `picture-by-picture` listed no ad segment at the 16 breaks of T-843 (02:00 to 03:00) and Purple got
it clean at the 8 breaks of the T-846 soak (06:00 to 07:00). From 16:00 it listed ad segments at all 11, with tokens
asked at the break and with tokens up to 67 minutes old (clean at one).

## Results

- From 16:00 on 2026-12-06, logged in, no type and platform asked inside a break gave a playlist without ad segments for
  any part of a break: the test profile had what the reporter of #113 had on 2026-12-04 (T-845, B-065).
- A token asked inside a break listed ad segments from its first answer. The reference script measured the same on 2026-12-03
  (commit `9c9dc0a`: about 100 fresh tokens in an 86 s break, each with its own ad) and since then holds the backup it
  has instead of asking new tokens.
- An `autoplay` token asked without `Authorization` before the break gave live segments through 8 of 11 breaks; that
  session had its ads at other moments.

## Open

- Whether the old `autoplay~anon` playlist keeps giving live segments through more breaks, at other hours and on other
  accounts; the sidecar's old tokens (younger, without the page's headers) did not at the 3 breaks they saw.
- Purple asks a new token for each type with ads 5 s later (F-10, F-26), which gives a new session (B-065); the tokens
  F-22 asks at the load are the old ones here, and Purple asks `autoplay` with `Authorization` when logged in (F-06).
