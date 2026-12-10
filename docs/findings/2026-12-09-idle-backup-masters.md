# Backup masters left unread until a midroll (T-867)

Date: 2026-12-09. Probe: [`idle_master_probe.py`](probes/idle_master_probe.py). Recordings: `~/purple-recordings/2026-12-09-t867` (outside the repo).

## Setup

Firefox 161 headless, four runs of 100 minutes at once: `/channel-be` and `/channel-bl`, each logged out (a new temporary profile) and logged in (a copy of the login profile). Sessions are asked and read from the twitch.tv page. Each one is a token, its master and the 480p media playlist, for `embed`, `popout` and `picture-by-picture` on `web` and `site` on `android`:

| Kind | Asked | Read |
| --- | --- | --- |
| steady | at the start | every 20 s |
| warm | at the start | every 5 minutes, and every 5 s in a break |
| stored | every 15 minutes outside a break | only in a break, every 5 s from its start to 40 s after its end, as Purple's stored masters (F-19, F-22) |
| fresh | at a break's start | every 5 s through the break |

A break is the page's own playlist listing ad segments. The first break of each run (the preroll at the load) is left out. A session counts as midroll or preroll by the `X-TV-TWITCH-AD-ROLL-TYPE` of the ads it listed in that break.

## Midrolls

| Channel | Profile | Midrolls | Length | From one's end to the next one's start |
| --- | --- | --- | --- | --- |
| `/channel-be` | logged out | 4 | 79 to 124 s | 20.5 to 21.2 min |
| `/channel-be` | logged in | 3 | 48 to 63 s | 21.4 to 21.5 min |
| `/channel-bl` | logged out | 13 | 64 to 224 s | 4.3 to 6.9 min |
| `/channel-bl` | logged in | 12 | 94 to 254 s | 3.7 to 5.0 min |

## Stored sessions unread 19 to 21 minutes

On `/channel-be`, stored sessions first read or read again at a midroll 19 to 21 minutes after their last read or their token:

| Profile | `embed`, `popout`, `site@android` | `picture-by-picture` |
| --- | --- | --- |
| logged out | 51: midroll 51, preroll 0 | 17: midroll 17 |
| logged in | 27: midroll 27, preroll 0 | 9: midroll 3, no ads 6 |

Their last read with ads, against the page's last: logged out 10 to 5 s before; logged in from 5 s before to 25 s after (median 25 s). Fresh tokens asked at the break's start: logged out 10 to 5 s before; logged in from 5 s before to 25 s after (median 0 s).

On `/channel-bl` a midroll came every 8 minutes, so no stored session was unread for 10 minutes or more there. Logged out, the sessions listed `PREROLL` at one of the midrolls: steady, warm, stored and fresh alike (3 of 39 steady reads, 12 of 402 stored).

## Result

At the midrolls, stored masters left unread 19 to 21 minutes listed the midroll every session listed and no preroll of their own. Their ads ended with the page's. B-071's new prerolls after 20 minutes or more were at reads outside a break. Gaps of 40 minutes or more before a midroll were not measured.

Tasks: T-867.
