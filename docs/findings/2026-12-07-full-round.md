# Full measurement round on e7ce4c3

Date: 2026-12-07, 10:34 to 12:20. The build of commit `e7ce4c3` (F-38 to F-58), settings at their defaults unless
named, headless and muted. Recordings in `~/purple-recordings/2026-12-07-full`.

## Level 2

Brave 156 on Linux, `python e2e/run.py all`: 19 of 20. L2-06 failed as on 2026-10-31 (`No playable format`: Brave on
Linux has no HEVC in Media Source). L2-16 to L2-20 (F-44 to F-58 against injected faults, a second `Worker` hook,
video on demand paths, the page's visibility) passed.

## Level 3, scripted scenarios

Brave 156, logged out, the same `run.py all`: 9 of 10 runs.

| Scenario | Result |
| --- | --- |
| L3-01 extension, userscript | passed |
| L3-02, L3-03 (20 min), L3-07, L3-08 (both modes), L3-12, L3-13 | passed |
| L3-11 | failed: a preroll Purple handled ended 61 s before the end of the watch, and no `reloadRequested` came at its end |

L3-11 kept only the timestamps of `adDetected`, `reloadRequested` and `playerReloaded`. F-38 releases a break's held
ad block, and a released break ends without F-15's reload (as the reference script's EarlyReleaseSkipReload). L3-11 now
keeps each Purple event's count and the `earlyRelease` events after the first ad, and checks a released break for no
`reloadRequested` (T-861). Seven more runs, Brave 156, logged out: 6 passed. In 3 of them a preroll was on: one had an
`earlyRelease` 49 `adDetected` in and was still on at the end of the watch, and two were still on with no release
yet. 4 loads had no break. The other run failed `video playing at the end`: the `<video>` played (`readyState` 4, not
paused) at 1.1 s after a restart during a preroll (`sequenceRestart`), behind the time 3 samples before.

## Soaks

Five sessions of 60 minutes at once, from 10:34 to 11:36, `debug` on, `--slot 1` to `--slot 5` (each on its own
directory channel):

| Session | Browser | Login | Channels | Stitched midrolls | `twitch-maf-ad` slots | Ad segments listed to the player / requested / from the network | Seconds still, freezes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `full-in-1` | Firefox 161 | in | /channel-bf, /channel-bn, /channel-bo | 3 (76 to 100 s) | 12 | 0 / 0 / 0 | 0, 0 |
| `full-in-2` | Firefox 161 | in | /channel-bh | 5 (62 to 110 s) | 13 | 0 / 0 / 0 | 0, 0 |
| `full-in-3` | Firefox 161 | in | /channel-bc | 3 (77 to 100 s) | 14 | 0 / 0 / 0 | 0, 0 |
| `full-out-brave` | Brave 156 | out | /channel-bp | 2 (126 and 156 s) | 13 | 104 / 22 / 0 | 0, 0 |
| `full-out-firefox` | Firefox 161 | out | /channel-bq | 2 (106 and 108 s) | 13 | 0 / 0 / 0 | 2, 1 |

The logged-in sessions ran on copies of the logged-in test profile. In 300 minutes, 15 stitched midrolls and 65
`twitch-maf-ad` slots: no ad segment reached the player from the network, and the page asked `edge.ads.twitch.tv`
nothing. The 22 ad segments the player asked for in `full-out-brave` were answered blank by Purple (F-14).
`full-in-1` left /channel-bn when its stream ended: the media playlist came with `#EXT-X-ENDLIST` at 10:53:26 after
two short segments (0.2 and 1.0 s), and Twitch's player paused at its last frame.

Backup types at the stitched midrolls (playlists read by Purple):

| Type | Logged in (11 midrolls): reads, with ads, clean, midrolls clean | Logged out (4 midrolls): the same |
| --- | --- | --- |
| `channel_home_live` (F-43) | 108, 30, 74, 10 | 93, 22, 50, 4 |
| `dashboard` (F-43) | 100, 29, 67, 10 | 88, 21, 51, 4 |
| `picture-by-picture` | 44, 0, 40, 9 | 14, 14, 0, 0 |
| `picture-by-picture@android` | 43, 0, 39, 2 | 14, 14, 0, 0 |
| `site` | 53, 45, 8, 6 | 36, 33, 3, 1 |
| `autoplay~anon` (F-41) | 3, 0, 2, 1 | 14, 14, 0, 0 |
| `popout`, `frontpage`, `mobile_web`, `embed`, `site@android` | 10 each, all with ads | 14 or 15 each, all with ads |
| `autoplay` | not read | 15, 15, 0, 0 |

Logged out, `autoplay~anon` was read at each break, though F-41 adds it only for a logged-in page: see the GQL
`Authorization` below (T-859).

### The features in the soaks

- F-38: `earlyRelease` at all 15 stitched midrolls; F-39 released the backup types whose own ad was over 28 times.
- F-44: one `decoderNudge`, at 11:11:17 on /channel-bq (logged out, Firefox), 63 s into a stitched midroll: the
  `<video>` stood at 530.0 s at `readyState` 2 inside the buffered range 499.99 to 534.91 (4.9 s ahead); moved 2 s
  ahead, it played at 532.3 s one second later (`freezeEnd` after 2 s, 19 frames).
- F-48: `adOverlayHidden` at each of the 7 loads.
- F-45, F-46, F-47, F-53 to F-58: no event (no frozen picture after a break, no catch-up, no video on demand page, no
  break served only by autoplay, no playlist with only blank segments, no reload, no other `Worker` assignment, no
  pause and no hidden page).
- F-52: no backup request aborted; the 91 `requestFailed` were `integrity` at the loads, as on 2026-11-27.

### Logged-out midrolls on Brave

At both stitched midrolls of `full-out-brave` only `channel_home_live` and `dashboard` had live segments, each in turn
behind the page's playlist (26 `backupBehind` in the session) and with ads at other reads. Purple went from one to the
other, merged their live segments (E5) and gave blank segments where neither covered the page's: 5 and 6 restarts of
the player (F-37 `blankRestart`, `sequenceRestart`, F-28), the picture at 360p or 480p for 2 to 3 s at 4 and 6 of them
(the backups' rendition), and the `<video>` paused 6 s in all in the first break and 15 s in the second, never with
the playhead still while it played. On Firefox, logged out, the two midrolls had 3 restarts each and no ad segment
listed (T-860).

## The page's GQL `Authorization` when not logged in

`docs/findings/probes/gql_auth_probe.py`, Brave 156, a new profile, record mode (no Purple), the directory and one
channel: 29 of the page's 30 GQL requests carried no `Authorization`, one carried `Authorization: undefined`. The
soaks recorded the header's name on the page's `PlaybackAccessToken` request (the one whose headers Purple keeps,
F-05). F-41 took any non-empty value for a login, so a logged-out page read `autoplay~anon` before `autoplay` at every
break, one more token and playlist (T-859).

## Video on demand

`docs/findings/probes/vod_ads_probe.py` on the latest past broadcast of /channel-be and /channel-bf, logged out,
Firefox 161: each played 0 to 92 s at 720p with no ad; 0 ad requests by `fetch` or XHR (`vodAdBlocked` 0), the 2
`iframe` loads of `s.amazon-adsystem.com/iu3` as on 2026-12-06, and F-48 hid the `sda-wrapper` once.

```bash
PURPLE_BROWSER=/opt/brave-bin/brave python e2e/run.py all --report <file>
python e2e/soak.py full-in-<n> --mode extension --browser firefox --debug --minutes 60 --slot <n> \
  --profile <copy of firefox.LOGIN_PROFILE> --out ~/purple-recordings/2026-12-07-full
PURPLE_BROWSER=/opt/brave-bin/brave python e2e/soak.py full-out-brave --mode extension --debug --minutes 60 --slot 4 \
  --out ~/purple-recordings/2026-12-07-full
python e2e/soak.py full-out-firefox --mode extension --browser firefox --debug --minutes 60 --slot 5 \
  --out ~/purple-recordings/2026-12-07-full
python docs/findings/probes/vod_ads_probe.py <out> <channel> <channel>
PURPLE_BROWSER=/opt/brave-bin/brave python docs/findings/probes/gql_auth_probe.py
python e2e/soak_report.py ~/purple-recordings/2026-12-07-full --json <file>
```
