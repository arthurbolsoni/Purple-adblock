# Browser runs of the reference script port (F-38 to F-58)

Date: 2026-12-06. The build of the uncommitted work after `4ab0b62` (2.8.1 with F-38 to F-52), settings at their
defaults unless named; from 21:30 the build with F-53 to F-56 as well. Tasks: T-848 to T-857.

## Level 2

Brave 156 on Linux, headless, against `sim/`, every scenario once:

```
PURPLE_BROWSER=/opt/brave-bin/brave python e2e/run.py L2-<nn>
```

| Run | Result |
| --- | --- |
| First build (F-40 asking no new token for a type with ads) | 13 of 15: L2-06 failed (`No playable format`: Brave on Linux has no HEVC in Media Source, as on 2026-10-31), L2-15 failed |
| L2-15 with `holdBackupTokens` off, same build | passed |
| F-40 as an addition (the first token kept next to the new ones) | L2-15 and L2-04 passed |
| Final build, L2-01 to L2-15 (three soaks running beside them) | 14 of 15: L2-06 failed as above |

L2-15 on the first build: no backup was clean (each backup token lists live segments up to the moment it is asked and
ad segments from there, B-012), the held tokens' live segments ended before the page's ad segments, and the 12 ad
segments of the break went blank (`merged` empty, `blank` 12, the playhead still 25 s). The merge (E5) takes the live
segments of the new tokens; F-40 now keeps the first token next to them.

`sim/` does not reproduce the ad block held after the live marker (B-066): F-38 and F-39 are covered at level 1 and on
twitch.tv.

## Level 3, scripted scenarios

Brave 156, headless, logged out, `python e2e/run.py all` (the level 3 part), then repeats of L3-01:

| Scenario | Result |
| --- | --- |
| L3-01 extension | passed; repeated twice later: 1 of 2 |
| L3-01 userscript | failed; repeated twice: 0 of 2 |
| L3-02, L3-03 (20 min soak), L3-07, L3-08 (both modes), L3-11, L3-12, L3-13 | passed |

Each failed L3-01 load came in a preroll on /channel-be that lasted the whole check (31 to 42 polls with ad segments,
62 to 84 s) with every backup type with ad segments (117 of 117 backup playlists in one load): Purple gave the player
the page's playlist with blank segments (F-14), 0 ad segments reached the network, and the `<video>` had no picture at
the end of the check (`readyState` 0, or 4 with the playhead at 0). The extension load that failed was the same case. The token requests at each load included `site@ps4` (F-42), `channel_home_live` and
`dashboard` (F-43).

The L3-03 soak (20 minutes on /channel-be, logged out) had a preroll at the load and one stitched midroll:

- Preroll, 58 s: every type had ad segments at every read, `site@ps4` (F-42) at 34 of 34; Purple gave the player 26
  blank segments and answered the 16 ad segment requests itself, 0 reached the network.
- Midroll at 19:40:30, 66 s: `channel_home_live` (3.1 s in) and `dashboard` (4.2 s in) were clean once each, then every
  type had ad segments; the merge (E5) replaced 50 ad segments with live ones and 27 went blank. The playhead reached
  the end of its buffer 7.6 s in (0.3 s ahead) and stood still 16 s in all; F-44 needs 4 s buffered ahead, so it did
  not act. At 49.1 s F-39 released `site` (`backupReleased` for the 10 types whose own ad was over), then F-37
  restarted the player (`blankRestart`), and F-38 released the page's playlist at 50.7 s (`earlyRelease`, 24 segments).
  No ad segment reached the network.

L3-01 waits out a preroll at the load since then (`common.wait_break_over`: no media playlist with ad segments read
for 5 s, 180 s at most) and reads the video after it. With the build of F-38 to F-56, at 21:50, twice in each mode,
logged out: 4 of 4 passed. All 8 loads (direct and client-side, on /channel-be) came in a preroll: 98 to 205 media
playlists with ad segments read, the wait 30 to 38 s; the `<video>` was playing when the wait began at 6 of them and
played within the next check at the other 2, and moved 3.1 to 3.2 s in the 3 s check after it.

## Video on demand page

Firefox 161, a new profile (logged out), the first past broadcast of /channel-be, 90 s per run, with Purple's default
settings and with `vodAdBlock` off. Probe:

```
python docs/findings/probes/vod_ads_probe.py ~/purple-recordings/2026-12-06-vod <channel> [--setting vodAdBlock=false]
```

| | default | `vodAdBlock` off |
| --- | --- | --- |
| `<video>` | played 0 to 92 s at 720p, no ad | the same |
| requests to ad hosts by `fetch` or XHR | 0 (`vodAdBlocked` 0) | 0 |
| requests to ad hosts that reached the network | 2 `iframe` loads of `s.amazon-adsystem.com/iu3` | the same |
| `[data-test-selector="sda-wrapper"]` | in the page, hidden by F-48 (`adOverlayHidden` 1) | the same |

The two Amazon requests are iframes, which neither Purple's hooks nor the reference script's reach. No ad was asked for by `fetch` or
XHR on that video, so F-47 had nothing to answer.

At 21:35 the same probe with the default settings on the latest past broadcast of six more channels (/channel-bc,
/channel-bd, /channel-bf, /channel-aj, /channel-ak, /channel-as), 90 s each, `~/purple-recordings/2026-12-06-vod2`:
on each the `<video>` played 0 to 91-94 s at 720p with no pause and no ad, the page made 0 requests to ad hosts by
`fetch` or XHR (`vodAdBlocked` 0) and 2 `iframe` loads of `s.amazon-adsystem.com/iu3`, and F-48 hid the
`sda-wrapper` once. On seven videos, logged out, Twitch asked for no video ad by `fetch` or XHR.

At 23:15 the same six videos logged in (a copy of the logged-in test profile, `--profile`, `vod-*-default-in.jsonl`):
the same on each, 0 ad requests by `fetch` or XHR, the 2 Amazon iframes, no ad on the player; one video resumed where
the account had left it (134,889 s) and paused once for 1 s at the change from 360p to 720p. Logged in or out, no
video on demand asked for an ad that F-47 answers.

## Logged-in soaks

Firefox 161, headless and muted, three sessions at once from 19:58 to 20:58, each on a copy of the logged-in test
profile, Purple's default settings with `debug` on:

```
python e2e/soak.py --mode extension --browser firefox --debug --minutes 60 --slot <n> --profile <copy> --out ~/purple-recordings/2026-12-06-port
python e2e/soak_report.py ~/purple-recordings/2026-12-06-port
```

The sessions stayed on one channel each, /channel-bc, /channel-bf and /channel-bg: 180 minutes in total. /channel-bg had
only `twitch-maf-ad` slots.

| | Count |
| --- | --- |
| Stitched midrolls | 6 (4 on /channel-bc, 2 on /channel-bf; 48 to 108 s) |
| Breaks with only the `twitch-maf-ad` slot | 33 |
| Ad segments in the playlists given to the player | 0 |
| Ad segments the player requested from the network | 0 |
| Page requests to `edge.ads.twitch.tv` | 0 |
| Seconds with the playhead still, in the breaks and the 60 s after | 0 |
| Frozen pictures, media errors, `<video>` errors | 0 |

Backup types at the 6 midrolls (playlists read by Purple):

| Type | Reads | With ad segments | Clean |
| --- | --- | --- | --- |
| `channel_home_live` (F-43) | 49 | 10 | 36 (3 behind) |
| `dashboard` (F-43) | 42 | 11 | 29 (2 behind) |
| `autoplay~anon` (F-41) | 24 | 0 | 22 (2 behind) |
| `site` | 17 | 17 | 0 |
| `popout`, `frontpage`, `mobile_web`, `embed`, `site@android`, `picture-by-picture`, `picture-by-picture@android` | 9 each | 9 each | 0 |
| `autoplay` | 1 | 1 | 0 |

`channel_home_live` and `dashboard` were clean at all 6 midrolls, 13 times on a new token asked after the type had
listed ad segments (F-09, F-40); `autoplay~anon` at the 5 midrolls it was read. That afternoon both home types listed
ad segments from a new token's first answer (B-065); the evening behavior is B-067.

Each midroll, from the first poll of the break on the main playlist:

| Start | Length | Ad segments from | First backup to the player | Blank segments | Live marker | F-38 release | Block dropped by Twitch | F-28 restart |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 20:00:51 | 66.0 s | 2.1 s | 3.0 s | 2 | 18.0 s | 20.3 s | 66.0 s | yes |
| 20:14:55 | 107.9 s | 60.1 s (a 60 s `twitch-maf-ad` slot first) | 60.4 s | 1 | 79.7 s | 82.2 s | 107.9 s | no |
| 20:30:53 | 47.9 s | 1.9 s | 2.1 s | 1 | 17.9 s | 20.5 s | 47.9 s | yes |
| 20:45:53 | 66.1 s | 2.8 s | 3.0 s | 1 | 21.8 s | 24.2 s | 66.1 s | no |
| 20:17:23 | 65.9 s | 2.0 s | 3.3 s | 2 | 36.0 s | 37.8 s | 66.0 s | yes |
| 20:37:09 | 78.0 s | 16.0 s | 16.8 s | 1 | 48.0 s | 50.1 s | 78.0 s | yes |

F-38 gave the player the page's playlist 1.8 to 2.5 s after the live marker, 25.7 to 45.7 s before Twitch dropped the
held block (B-066); up to then the player had backups. 4 s after each break the playhead had moved 4.0 to 4.1 s with
239 to 241 frames decoded at 1280x720. At the F-28 restarts the player's `currentTime` started again from 0 (from 180,
1150, 1197 and 1800 s) while the picture went on; `soak.py` compares `currentTime` between drains and noted "player
not progressing" once for this (20:31:41), with the per-second samples moving 1 s a second.

The page events of the port: `adOverlayHidden` 1 to 2 per session at the load (the stream display ad wrapper, F-48),
`earlyRelease` at the 6 midrolls (F-38); no `decoderNudge`, `wedge`, `wedgeReload` or `driftCatchUp` (no still
playhead and no frozen picture to act on), no `vodAdBlocked` (no video on demand page). The page's picture-by-picture
player (a second `<video>`, `pbyp` class) came at the stitched midrolls on /channel-bc and stayed about 15 minutes, as
in the soaks of 2026-11-27 and of that morning; Purple answers its master empty (E10), so it logs "Response body is not
a valid M3U8". `requestFailed` `integrity` at the loads, as on 2026-11-27.

## The remaining reference features (F-53 to F-56)

Brought later the same evening: F-53 (`FastAutoplayFirstTry`), F-54
(`EarlyReloadPollThreshold`), F-55 (the keys and sound kept across the reload, `RecoverFromSilentMute`), F-56 (the
`Worker` guard and `reinsertWorkers`), and the reload's `video-quality` write only over a fixed quality (the reference script's issue #342).
`replaceServerTimeInM3u8` does not apply: Purple answers each usher request with the master that request fetched.

Level 2, Brave 156 headless, on the isolated page's new opt-ins (a React root like Twitch's, injected faults, a second
`Worker` hook; `sim/page/index.html`):

| Scenario | Result |
| --- | --- |
| L2-16 | passed, 24 of 24 checks. `nudge`: the `<video>` stopped 2.0 s into the break at 29.9 s; F-44 moved it to 31.9 s 2.0 s later (`decoderNudge`), and it played on. `wedge`: the frame count still from the break's end at 43.8 s; F-45 paused and played the player 3.7 s later (`wedge`). `wedge-reload`: the frame count still through that pause and play (3.6 s); F-45 reloaded the player 7.8 s after the break's end (`wedgeReload`, `setSrc` with the same instance and token). The video played at the end of each run and no ad segment was requested |
| L2-17 | passed, 10 of 10 checks: after 3 polls whose playlist listed only blank segments (`site` with ads, `embed` with no master) the worker asked a reload (`earlyReload`), one `setSrc`, none at the new session's own preroll; the player, with sound after the click, muted itself 1 s after `setSrc`, and F-55 gave the sound back 3 s after the reload (`muteRestored` `restore`); `video-quality` was `{"default":"auto"}` at `setSrc` and after |
| L2-18 | passed, 18 of 18 checks: `nosub` reinserted (the player's worker created through it and Purple's injector, running Purple), `other` refused (Purple's class kept), `other` with `guardWorker` off taken (the worker without Purple's code). At 23:20, with TwitchNoSub's own `app.js` (besuper/TwitchNoSub `4b30ed4`) loaded after and before Purple's bundle: 29 of 29; in both the player's worker ran Purple's code and imported TwitchNoSub's `patch_amazonworker.js`, and the video played. Loaded after, its class extends Purple's (F-56 `chained`); its assignment comes before the page sends `debug`, so no event is seen |
| L2-19 | passed, 27 of 27 checks (2026-12-07 00:30): the isolated page moved to `/videos/<id>` and `/<channel>/v/<id>` with `history.pushState`; with the defaults its 8 requests there (`edge.ads.twitch.tv` and `amazon-adsystem.com`, `fetch` and XHR) got an empty 200 in the page, `edge.ads.twitch.tv` from F-04 (6 `csaiBlocked`, on every path) and Amazon from F-47 (4 `vodAdBlocked`); with `blockCsai` off F-47 answered all 8 (8 `vodAdBlocked`) and only the page's own path reached `sim/` (2); with both off all went out (6 at `sim/`, Amazon failing on the network) |

The first runs of L2-16 and L2-17 failed on the scenarios: the `wedge` fault began 1.5 s after the break, when F-45
had already seen 3 ticks with frames decoded and ended its watch (its design: a player that decodes after the break is
healthy), and L2-17's preroll filled a 14-segment window from its end, so no playlist listed only blank segments. The
fault now begins at the break's end, and the page's token starts its preroll playlist at its first segment (B-029).

Logged-in soaks with the build of F-38 to F-56, Firefox 161, headless and muted, three sessions at once from 21:45 to
22:30 on copies of the logged-in test profile, `debug` on, `~/purple-recordings/2026-12-06-port2`:

| Session | Settings | Channels | Stitched breaks | `twitch-maf-ad` slots |
| --- | --- | --- | --- | --- |
| `port2-hop` | defaults, `--hop 100` (16 loads) | 16, prerolls on /channel-bi, /channel-bj, /channel-bk | 3 prerolls | 3 |
| `port2-f49off` | `stripAdSlotMarkers` off | /channel-bg (a preroll at the load), /channel-bh | 1 preroll, 3 midrolls | 7 |
| `port2-defaults` | defaults | /channel-bf | 2 midrolls | 9 |

Over the 130 minutes and 28 breaks: 0 ad segments in the playlists given to the player, 0 requested from the network,
the playhead never still; one picture freeze of 3 s, 7.6 s into a `twitch-maf-ad` slot on /channel-bh with the marker
given to the player (`port2-f49off`), 62 frames decoded in it with the playhead moving. `earlyRelease` (F-38) at all 9
stitched breaks, F-28 restarts at 3, F-24 restarts at the 4 prerolls.

The 4 logged-in prerolls (42 to 44 s): `site@ps4` (F-42) listed ad segments at all 11 of its reads, as did every
`web`, `android` and home type; `autoplay~anon` (F-41) was clean at 2 of them and served them from 0.8 and 1.2 s, and
`picture-by-picture` was clean at the other 2 and served them from 0.7 and 1.0 s (it comes before the autoplay types in the
list, and Purple read no further). At the 5 midrolls `channel_home_live` and
`dashboard` were clean at each and served first (0.2 to 3.5 s; 60.2 s at a break that began with a 60 s
`twitch-maf-ad` slot), as at 21:00 (B-067).

F-49's control: with `stripAdSlotMarkers` off the `twitch-maf-ad` marker reached the player at all 7 slots of
`port2-f49off`, and the page made no request to `edge.ads.twitch.tv`, neither to the network nor answered by F-04
(`csaiBlocked` 0); the same at the 9 slots of `port2-defaults` with the marker removed.

Two more sessions on /channel-bf from 22:35 to 23:05 (`~/purple-recordings/2026-12-06-port3`), one with
`stripAdSlotMarkers` and `scrubAdUrls` off, one with `scrubAdUrls` off: 6 and 6 slots, one stitched midroll each
(0 ad segments to the player). With both off the marker reached the player at all 6 slots with its attributes as
Twitch sent them (`X-TTV-MAF-AD-COMMERCIAL-ID`, `-RADS-TOKEN`, `-DECISION`, `-PRIMARY-POD`, `-FALLBACK-FORMATS`,
`-AD-SESSION-ID`; no `X-TV-TWITCH-AD-…-URL`, the attributes F-50 rewrites), and the page made no request to
`edge.ads.twitch.tv` at any of the 12 slots (`csaiBlocked` 0). In these runs neither F-49 nor F-50 is what keeps the
page from asking: on 2026-10-07, without Purple and logged out, each slot had 1 to 4 requests (B-033). What changed is
Q-019.

F-53 did not act: the 2 prerolls served only by `autoplay~anon` were followed by a channel change (a new page load and
worker), and no channel had two stitched breaks in a row that only autoplay served. F-54 and F-55 did not act: a backup
type was clean at every break, so no playlist listed only blank segments. F-56 noted no other `Worker` assignment.

### Fake breaks on twitch.tv for F-53 to F-55

`e2e/soak.py --fake-breaks` on Firefox 161, headless and muted, logged out, `debug` on, with three new options
(`e2e/worker-logger.js`): `--fake-backup-clean TYPES` leaves the backups of those types as Twitch sent them while
every other backup is all ads, `--fake-fail TYPES` answers Purple's usher requests for those types with 404, and
`--sound` presses a key in the page and unmutes the player with its own button. Recordings in
`~/purple-recordings/2026-12-06-fake`.

`f53`, 23:10 to 23:25 on /channel-bl (one load), `--fake-breaks 75:30 --fake-backup-ads --fake-backup-clean autoplay`:
12 fake windows, 10 breaks as Purple saw them, because two real midrolls (23:14:15 and 23:22:45, 120 s each) joined
two windows each, and a real preroll was on the first.

| Break | Types read first | Served by |
| --- | --- | --- |
| 1 (preroll and window 0) | the normal order, `site@ps4` first | `autoplay~anon` 7.6 s in, every other type with ads |
| 2, 3 (windows 1, 2) | `autoplay~anon` | `autoplay~anon` from 1.8 and 1.3 s |
| 4 (real midroll, windows 3, 4) | `autoplay~anon` | `autoplay~anon`, then `autoplay` and `channel_home_live` once Twitch put its own ad on `autoplay~anon` too |
| 5 (window 5) | the normal order, `channel_home_live` first | `autoplay~anon` 20.8 s in |
| 6 to 9 (windows 6 to 9) | `autoplay~anon` | `autoplay~anon` from 0.2 to 1.7 s |
| 10 (real midroll, windows 10, 11) | `autoplay~anon` | `channel_home_live` 33 s in, `dashboard`; blank segments while Twitch's ad was on both autoplay types |

After a break served only by autoplay the next one read the autoplay types first (breaks 2, 3, 4, 6 to 10), and a
break another type served brought the normal order back (break 5). The 5-break rule (one break in the normal order
after 5 served by autoplay read first) was not reached: the real midrolls ended each run of autoplay breaks at 2 and
4. The playlists given to the player listed 0 real ad segments; the 5 ad-titled segments it fetched from the network at
break 10 were live segments (titled `live` by Twitch when the player fetched them 8 to 0 s before the break; the next
fake window retitled them).

`f53b`, 23:34 to 23:54 on /channel-bm (one load), `--fake-breaks 50:20 --fake-backup-ads --fake-backup-clean autoplay`:
24 windows, 18 breaks as Purple saw them. Three gaps between windows kept the break going: two `twitch-maf-ad` slots
(after windows 3 and 8; Purple keeps a marked playlist in the break) and a stitched midroll at 23:46:41. As Purple
counted them:

| Breaks (windows) | Types read first | Served by |
| --- | --- | --- |
| A (0) | the normal order | `autoplay~anon` 1.1 s in, the 11 other types with ads |
| B to F (1, 2, 3+4, 5+6, 7) | `autoplay~anon` | `autoplay~anon` from 0.6 to 1.2 s |
| G (8+9) | the normal order, `site@ps4` first | `autoplay~anon` 1.5 s in |
| H on (10 to 23) | `autoplay~anon`, except at the stitched midroll (15), where Twitch's ad was on `autoplay~anon` | `autoplay~anon` or `autoplay` from 0.5 to 1.3 s; `site` and `channel_home_live` once clean at the midroll |

G is the sixth break after the arming and the first after 5 served by autoplay read first: it used the normal order
once, found every source type with ads, and the next break read autoplay first again. To the player: 0 segments from a
stitched range; the 6 ad-titled ones it fetched at the midroll were live segments it had fetched 9 to 0 s before.

`f54` found no channel: every card of its directory slot was behind a content gate or claimed in a `current.txt` left
by sessions killed on 2026-11-20 and 2026-11-27. Claims are now renewed every 30 s and one older than 10 minutes does not
count (`e2e/claims.py`). `f54b`, 23:33 to 23:45 on /channel-bl (one load, unmuted at the load, a key pressed in the page:
`navigator.userActivation` active), `--fake-breaks 120:45 --fake-backup-ads --fake-fail embed --sound`: 6 windows.

- F-54: in each window, after 3 polls whose playlist listed only blank segments (every backup type with ads, `embed`
  without a master: 404), the worker asked a reload 3.2 to 4.5 s into the window (`earlyReload`, `playerReloaded` ok,
  a new usher request). /channel-bl had its own preroll on the main playlist at the load (`POD-LENGTH` 2), and every new
  session started with a stitched break of its own (B-045: 12 of 12), so F-54's limit of one reload per ad of the pod
  allowed a second, 3.1 to 3.7 s after the first (38.4 s at one window): 12 reloads in 6 windows. The new sessions' ads made Purple's breaks
  66 to 102 s long for 45 s windows; the player got blank segments through them, and `channel_home_live`, `dashboard`
  or `popout` once clean.
- F-55: the `<video>` kept its sound (not muted, volume 0.5) at the 25 samples, across the 12 reloads; Twitch's player
  did not mute itself after any of them, so F-55 gave nothing back (no `muteRestored`). L2-17 covers a player that
  comes back muted.
- The same run on Brave 156 (the fake breaks and `--sound` on Chromium since then), 2026-12-07 00:12 to 00:25, logged
  out: `f55brave` (headless Chromium's own autoplay policy; /channel-bl, then /channel-be once the harness saw no
  unmarked main playlist for 180 s) 7 reloads, `f55policy` (`--autoplay-policy=document-user-activation-required`, the
  desktop policy; /channel-bl) 11 reloads. The `<video>` kept its sound at every sample of both, no `muteRestored`.
  Over the 30 live reloads on two browsers and three autoplay policies, Twitch's player never came back muted. To the
  player: 0 segments from a stitched range in either (the 76 ad-titled ones it fetched were live, retitled).
- To the player: 0 segments from a `twitch-stitched-ad` range. The 95 ad-titled segments it fetched from the network
  were live ones (dates outside every stitched range), titled as ads by the fake windows.

Commands (Firefox: `PURPLE_FIREFOX`, Mozilla's 161 build):

```bash
python e2e/soak.py f53b --mode extension --browser firefox --debug --minutes 20 --slot 1 --rotate 0 \
  --fake-breaks 50:20 --fake-backup-ads --fake-backup-clean autoplay
python e2e/soak.py f54b --mode extension --browser firefox --debug --minutes 12 --channel /channel-bl --rotate 0 \
  --fake-breaks 120:45 --fake-backup-ads --fake-fail embed --sound
```

### F-53 on real stitched breaks, logged in

Two Firefox 161 sessions on copies of the logged-in profile, 2026-12-07 00:05 to 01:26, one load each (the worker kept
F-53's state), `--setting 'backupPlayerTypes=["site","popout","embed","frontpage","mobile_web"]' --setting
androidBackups=false` (the web types, all with ads at night midrolls, B-067, so only the autoplay types appended by
F-09 could serve), `~/purple-recordings/2026-12-07-f53real`.

`f53real-bh` on /channel-bh: 8 stitched midrolls (2 or 3 ads, 17 segments), each served only by `autoplay~anon`.

| Midroll | Types read first | Served by |
| --- | --- | --- |
| 1 (00:07:54) | the normal order, the 5 web types with ads | `autoplay~anon` 1.3 s in |
| 2 to 6 (00:15:54, 00:23:54, 00:39:52, 00:55:54, 01:03:52) | `autoplay~anon` | `autoplay~anon` 0.2 to 0.5 s after the stitched start |
| 7 (01:11:54) | the normal order, the 5 web types with ads | `autoplay~anon` 1.4 s in |
| 8 (01:19:54) | `autoplay~anon` | `autoplay~anon` 0.2 s after the stitched start |

Midroll 7 is the sixth break after the arming and the first after 5 served by autoplay read first: it read the normal
order once, found every web type with ads, and the next break read autoplay first again. The `twitch-maf-ad` slots
between the midrolls (one ended 8 s before midroll 8) used no backup and left the order as it was. `f53real-bf` on /channel-bf: 4 stitched
midrolls, each served by `autoplay~anon` and by `popout` or `site` once clean, so none armed F-53 and each read the
normal order. To the player: 0 ad segments listed and 0 fetched at the 39 breaks of both sessions (12 stitched
midrolls, 27 `twitch-maf-ad` slots).

```bash
python e2e/soak.py f53real-bh --mode extension --browser firefox --debug --minutes 80 --channel /channel-bh \
  --rotate 0 --profile <copy of firefox.LOGIN_PROFILE> \
  --setting 'backupPlayerTypes=["site","popout","embed","frontpage","mobile_web"]' --setting androidBackups=false
```

### F-55 with audible autoplay blocked

`f55block`, Firefox 161, 2026-12-07 00:28 to 00:40, logged out, /channel-bl, `PURPLE_FIREFOX_PREFS='{"media.autoplay.default":
1}'` (Firefox's "block audio": a page plays sound only after the viewer's activation), the f54b options. Twitch's
player started muted (`before: true` in the `sound` note); the key in the page and the player's unmute button gave it
sound. 13 F-54 reloads in 6 windows: the `<video>` kept its sound at every sample (not muted, volume 0.5), no
`muteRestored`. After each reload the `<video>` sat at `readyState` 0, `networkState` 0, paused, with Twitch's loading
spinner for the rest of the window (every type with ads or no master: nothing to play), and played again when the
window ended (F-37's restart). A second `<video>`, muted and paused, was in the page at 2 samples. To the player: 0
segments from a stitched range (the 85 ad-titled ones it fetched were live, retitled).

### Q-019 controls

Five sessions on /channel-bf, `--channel` with `--rotate 0`, headless and muted (`~/purple-recordings/2026-12-06-q019`):
the page's `edge.ads.twitch.tv` requests read from its resource timing entries (`e2e/recorder.js`, as on 2026-10-07 on
Edge), the player's worker requests from the worker logger.

| Session | Browser | Purple | Login | `twitch-maf-ad` slots | Stitched midrolls | `edge.ads.twitch.tv` requests |
| --- | --- | --- | --- | --- | --- | --- |
| `q019-rec-in` | Firefox 161 | no (record) | in | 5 | 1 | 0 |
| `q019-rec-out` | Firefox 161 | no (record) | out | 5 | 1 | 0 |
| `q019-popout-off` | Firefox 161 | `forcePopoutToken` off | in | 5 | 1 | 0 |
| `q019-brave-rec` | Brave 156 (Shields without filter lists) | no (record) | out | 3 | 2 | 0 |
| `q019-brave-ext` | Brave 156 | defaults | out | 6 | 2 | 0 |

```bash
# logged in: --profile <a copy of firefox.LOGIN_PROFILE>; Brave: PURPLE_BROWSER, without --browser
python e2e/soak.py q019-rec-out --mode record --browser firefox --minutes 30 --channel /channel-bf --rotate 0
python e2e/soak.py q019-popout-off --mode extension --browser firefox --debug --minutes 30 --channel /channel-bf \
  --rotate 0 --profile <copy> --setting forcePopoutToken=false
```

Without Purple the page asked no ad at 13 slots, and the player's worker asked no host but Twitch's playlists,
segments, `stats.live-video.net` and the IVS wasm. On 2026-10-07 (Edge, logged out, without Purple) each slot had 1
to 4 requests (B-033). With Purple the player got 0 ad segments from the network at the 3 midrolls (the 5 ad-titled
segments it asked were answered blank).

In `q019-rec-in` (logged in, without Purple) a second `<video>`, muted, 640x360, came at the midroll of 23:17:22 and
played until the end of the session (19.5 minutes, 41 of the 61 samples); logged out it went with the ad (2 samples).

## The reference script's resumes (F-57, F-58)

The reference script changed four times on 2026-12-07 (00:31 to 03:12 UTC). Brought: the hidden-tab resume guard
(issue #255, F-58) and the buffering pause (a pause while Twitch's player says `Buffering` and not paused is not the
viewer's, in F-57, F-58 and F-55's backstop); with them the 3000 ms post-reload resume and the tab-focus resume,
there before and not brought (F-57). The capture's poll budget and the log lines for a frozen picture and for
pauses the reference script did not cause are its own log and capture tools ([research](../research.md)).

What the runs showed about Twitch's player (Amazon IVS's core, the same in the IVS player of level 2):

- A `play()` on its `<video>` is a native call to it: the player pauses the element at once and plays through its core,
  0.2 to 0.4 s later in a visible page. The first build counted that pause as a new one, and in a hidden page F-58
  spent its two chains on one pause. A pause up to 250 ms after Purple's play is now the player's answer.
- Paused through its own `pause()` (as Twitch pauses itself) in a hidden page, the player played only once the page was
  visible again: on twitch.tv with Brave 156 (window minimized) and Firefox 161 (a second tab in front), and on the
  isolated page with the visibility set by the test, whichever `play()` was called (the `<video>`'s or the player
  object's). F-58's play and its retries were each answered with a pause.
- The player object's `play()` did nothing for a `<video>` paused under a core that still played (L2-20 `reload`,
  the element paused 500 ms after `setSrc`); the `<video>`'s `play()` played it. F-57 and F-58 play the `<video>`.
- With only the `<video>` paused (its `pause()`, the core still playing), Twitch's player played it again by itself
  once the page was visible.
- `lib.Session.prepare` turns on CDP's focus emulation, under which the page reads `visible` in any window state; the
  probe turns it off before minimizing. A second tab in front leaves a headless Chromium page visible.

Level 2: L2-20 passed, 34 of 34 checks (Brave 156). Level 3 (`docs/findings/probes/play_resume_probe.py`, logged out,
/channel-be, the player paused through its own `pause()`; `~/purple-recordings/2026-12-07-resume`):

| Browser | Settings | Paused through | Hidden, after each of 3 pauses | Visible again, 2.5 s | Visible pause, 3 s | `playResumed` |
| --- | --- | --- | --- | --- | --- | --- |
| Brave 156 | both off | the player | paused | paused | paused | none |
| Brave 156 | defaults | the player | paused | playing | paused | `hidden` (`paused`), `focus` (`played`) |
| Firefox 161 | both off | the player | paused | paused | paused | none |
| Firefox 161 | defaults | the player | paused | playing | paused | `hidden` (`paused`), `focus` (`played`) |
| Brave 156 | both off | the `<video>` | paused | playing | paused | none |
| Brave 156 | defaults, first build | the `<video>` | paused | playing | paused | `hidden` twice, `focus` |

With the defaults, the probe's first pause came at 1.03 s (Brave) and 1.08 s (Firefox); F-58 played the `<video>` at
once and at its retries (run by the hidden page's timers about once a second, the last at 5.3 s and 5.1 s), and each
play was answered with a pause within 2 ms. The probe's next two pauses, on a player already paused, gave no pause
event. Back to visible, F-57 played it at once: `playing` 0.27 s later on Firefox; on Brave `playing` 0.37 s later, a pause
in the same millisecond and `playing` again at 0.70 s. The pause in the
visible page stayed until the probe played it.

`f57reload`, Brave 156 with the desktop autoplay policy, 2026-12-07 01:25 to 01:33 on /channel-be, the f54b options:
after each of the 4 F-54 reloads the `<video>` was paused at `readyState` 0; F-57 played it 3 s after the reload
(`playResumed` reload, `paused` false), it stayed at `readyState` 0 while the window left nothing to play, and it played
from the window's end (`readyState` 4, its time moving) at each.

```bash
python docs/findings/probes/play_resume_probe.py <out> directory [--firefox] \
  [--setting resumePausedPlayer=false --setting backgroundResume=false]
PURPLE_EDGE_ARGS='--autoplay-policy=document-user-activation-required' python e2e/soak.py f57reload --mode extension \
  --debug --minutes 8 --rotate 0 --fake-breaks 120:45 --fake-backup-ads --fake-fail embed --sound
```

## Open

- A video on demand with an ad asked by `fetch` or XHR, for F-47: none on 13 loads of 7 videos, logged out and in.
- A live break where the player stalls or freezes after the splice, for F-44 to F-46 (L2-16 injects it).
- A real break where every playlist given to the player lists only blank segments while a backup type failed, for F-54
  (fake breaks and L2-17 cover it).
- A reload on twitch.tv after which Twitch's player comes back muted, for F-55 (L2-17 covers it; 43 live reloads on
  Firefox and Brave, with sound allowed and with audible autoplay blocked, kept the sound).
- What the page does at a `twitch-maf-ad` slot now: no `edge.ads.twitch.tv` request at 13 slots without Purple on
  Firefox and Brave (Q-019), so F-49 and F-50 have no request to prevent in these runs.
