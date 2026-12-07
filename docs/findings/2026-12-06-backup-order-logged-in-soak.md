# The backup chain with `site@android` before `picture-by-picture`, logged in (T-846)

Date: 2026-12-06. Firefox 161.0 (Linux), extension mode, the build of the commit that moved `site@android` (2.8.1 with
T-844 and T-846), settings at their defaults, `--debug`. Probe: [`e2e/soak.py`](../../e2e/soak.py), three sessions at
once, each on a temporary copy of the logged-in test profile (the whole profile without its saved session, as in
[T-843](2026-12-06-android-backups-with-ads.md#method)), deleted after the run:

```
python e2e/soak.py t846-<a|b|c> --mode extension --browser firefox --debug --minutes 60 --stop-after-breaks 3 \
    --slot <0|1|2> --profile <copy of firefox.LOGIN_PROFILE> --out ~/purple-recordings/2026-12-06-t846
```

Recordings in `~/purple-recordings/2026-12-06-t846/`.

## Sessions

150 minutes (60, 60 and 30: the third reached 3 stitched breaks), 4 channels. Every backup token request (493, sent
through the page, F-06) had `Authorization`, from the first to the last break. 8 stitched breaks: 7 midrolls of 50 to
77 s (one cut 14 s in, when the session moved to another channel) and 1 preroll of 40 s at a load, with 5 ad segments in
the page's playlist. Besides them 32 `twitch-maf-ad` slots over live segments, with no ad segment.

## Breaks

| | tries | `ads` | `clean` |
| --- | --- | --- | --- |
| `site` | 79 | 68 | 11 (one break) |
| `popout`, `frontpage`, `mobile_web`, `embed` | 64 to 66 each | all | 0 |
| `site@android` | 64 | 64 | 0 |
| `picture-by-picture` | 241 | 0 | 241 |

`picture-by-picture@android` and `autoplay` were never reached: `picture-by-picture` came clean first at every poll.

- At each break the first backup reached the player 0.61 to 1.08 s after Purple saw the ad segments, and it was
  `picture-by-picture` (360p, `360p30` on the 30 fps channels). At one break `site` came clean after 23 polls and the rest
  of the break went at 720p60 on it.
- No media playlist with ad segments reached the player: 0 of 305 during the breaks.
- The page's `<video>` was 640x360 during the breaks. At each break's end the player restarted (F-28 `segmentRepeat` or
  a sequence restart): `currentTime` went back to 0 and moved again within 1 s. From 3 s before each break to 40 s
  after it no other sample stood still for more than 1 s. The soak's `player not progressing` notes are that restart
  (`currentTime` lower than at the drain before).
- At one load, 3 ms after it, the 9 backup token requests failed with `request what=integrity status=0` (asked before
  the page's integrity token was known), as in the logs of #113 (T-843). The break that started with that load got its
  first backup 0.71 s after the ad segments.

## Results

- With `site@android` before `picture-by-picture`, the 8 logged-in stitched breaks of the test profile went to
  `picture-by-picture` within 1.1 s and gave the player no ad segment. `site@android` had ads at all 64 tries (B-064).
- The reporter of #113 had ads on `picture-by-picture` at 4 of 6 breaks; on the test profile it was clean at all 8 here
  and at all 16 of T-843 (T-845).
