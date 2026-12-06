# Backups asked with platform android or ios get a logged-in viewer's breaks (T-843, #113)

Date: 2026-12-06. Firefox 161.0 (Linux), record mode (no Purple, so the page's player got Twitch's breaks). Probe:
[`logged_in_backups_probe.py`](probes/logged_in_backups_probe.py), parts `midroll` and `backups --combos`, with
`--profile login-copy`. Recordings in `~/purple-recordings/2026-12-06-t843/`.

## The report

Issue #113, 2026-12-04, Purple 2.8.1 on Firefox 161, logged in: "Persists". In the two logs attached, at 4 of 6
stitched breaks every backup type had ads, `site@android` and `picture-by-picture@android` included, and the player
loaded until a backup came clean or the break ended; at the other 2 `picture-by-picture` (web) was clean (T-843). On
2026-11-27 no type asked with `android` or `ios` listed ad segments on the logged-in test profile (B-063, 29 loads), and
F-35 put `site@android` first in the chain on that basis.

## Method

The logged-in test profile, logged in again on 2026-12-06 in a plain Firefox window. Several sessions ran at once, each
on a temporary copy of that profile (`--profile login-copy`). A first run copied the cookies alone: twitch.tv's own
client dropped the login within 3 minutes in each of the 5 sessions (the `auth-token` cookie gone, the page's GQL
requests without `Authorization`), while the token still passed Twitch's `oauth2/validate`. Its breaks are left out
below. The runs counted here copied the whole profile without its saved session: the page's headers had
`Authorization` and every token named the viewer, at the start and at each break.

- `midroll`: one channel per session, 40 to 60 minutes, 6 channels (one went offline after 20 minutes, with no break):
  279 minutes. At the start each of 11 types (the 7 of F-09, plus `site` and `picture-by-picture` with `android` and
  with `ios`) gets a token ("old"); when the page's ad overlay shows, each gets a new one ("new"); both playlists are
  read every 5 s until 30 s after the overlay is gone.
- `backups --combos`: 30 directory channels, one load each; at the load the 7 types with `web`, `android` and `ios` (21
  tokens) and each playlist read every 5 s for 40 s.

## Midrolls

12 breaks with ads in the page, 1 at a load and 11 inside the session, 37 to 95 s of reads each; the old tokens were 0
to 53 minutes old. Breaks where the type's playlists (old and new) listed ad segments:

| type | `web` | `android` | `ios` |
| --- | --- | --- | --- |
| `site` | 12 | 12 | 12 |
| `picture-by-picture` | 0 | 0 | 0 |
| `popout`, `frontpage`, `mobile_web`, `embed` | 12 each | - | - |
| `autoplay` | - | 12 | - |

At every break the old and the new tokens of a type agreed. `picture-by-picture` listed no ad segment in any read, with
any platform. The first run (cookies only) had 3 breaks while its tokens were still asked with `Authorization`, with the
same result; they are not counted.

## Prerolls

30 loads, every one live, 630 tokens, all naming the viewer. Loads where the type's playlist listed ad segments:

| | `web` | `android` | `ios` |
| --- | --- | --- | --- |
| 4 loads with a page preroll | every type 4, `picture-by-picture` 0 | every type 4, `picture-by-picture` 0 | every type 4, `picture-by-picture` 0 |
| 26 loads without | `embed` 7, the others 0 | 0 | 0 |

## Against 2026-11-27

| logged in | 2026-11-27 (B-063) | 2026-12-06 |
| --- | --- | --- |
| `android` and `ios`, page prerolls | 0 of 6 for every type | 4 of 4 for every type but `picture-by-picture` (0) |
| `site@android`, midrolls | 0 of 2 (81 and 59 s) | 12 of 12 |
| `picture-by-picture`, any platform | 0 | 0 of 16 breaks |
| web types | every one but `picture-by-picture` at prerolls | the same, and at midrolls |

Logged out, in the first run after the page lost its login: 2 loads with a page preroll, where all 21 combinations
listed ad segments, `picture-by-picture` with `android` and `ios` and `autoplay` with `android` too (none of those on
2026-11-27).

## Results

- Since 2026-12-04 at the latest (the reporter's logs), a logged-in viewer's breaks reach the backup tokens asked with
  `android` and `ios` as they reach the `web` ones. F-35's `site@android` had ads at all 16 breaks here; it costs one try
  at the head of the chain and gives no clean backup. It moved to the place before `picture-by-picture` (T-846).
- On the test profile `picture-by-picture` was the one clean type at all 16 breaks, with any platform: Purple's chain
  reaches it after the types before it come back `ads` and plays the break at 640x360.
- The reporter's breaks had ads on `picture-by-picture` too at 4 of 6 (`picture-by-picture@android` at the 4 where it
  was tried). No type and platform measured here gives that viewer a clean backup; the difference between the two
  accounts is not known.

## Open

- What makes `picture-by-picture` get ads for the reporter and not for the test profile (account, region, how many
  breaks the viewer has had).
- The logged-out side with more than 2 prerolls.
