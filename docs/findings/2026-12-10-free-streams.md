# Playlists without ads in a break, and the volume of tokens (T-869)

2026-12-10. Which requests give a media playlist without ad segments while the page lists a stitched break, and
whether asking many tokens brings more ads. Probe: `probes/free_stream_probe.py`, record mode (no Purple), Firefox 161
headless and Brave 158 headless, logged out on a new profile or logged in on a copy of the logged-in Firefox profile,
one IPv4 address. Raw records in `~/purple-recordings/2026-12-10-free-streams/` (not in the repo).

| Part | Time (local) | Arms |
| --- | --- | --- |
| 1 | 03:00 to 03:32 | survey (Firefox, logged out); watch and burst smoke runs |
| 2 | 04:03 to 05:10 | watch (Firefox logged out, Firefox logged in, Brave logged out), burst (Firefox, logged out), prerolls; surveys logged in and on Brave at 04:33. 30 min light, then the heavy phase from 04:33; stopped at 05:10 with the session that drove it |
| 3 | 10:44 to 14:15 | burst (Firefox and Brave, logged out), watch (Firefox, logged in), prerolls; 30 min light, 120 heavy from 11:14, 60 light. The watch arm stopped at 13:35 (the page ran out of memory) |
| 4 | 14:32 to 17:01 | order (Brave and Firefox, logged out), prebreak (Firefox and Brave, a new profile per load) |
| 5 | 17:05 to 17:16, 19:07 to 20:48 | cold (no browser); pagetoken (Firefox and Brave, logged out, a new profile per load); prebreak arms bareEmbed and pyBare (Firefox) |
| 6 | 20:52 to 22:21 | pagetoken (Firefox and Brave, logged out, a new profile per load), six variants |
| 7 | 22:35 to 01:52 | Purple's build with F-63 against 2.9.0 and against this tree with F-63 off (Firefox and Brave, logged out, a new profile per load); pagetoken logged in (Firefox, a copy of the logged-in profile, no Purple) |
| 8 | 02:00 to 03:10 | Purple's build with F-63 off, with and without a page change to F-37's pause (Firefox and Brave, logged out); the Brave channel without Purple |
| 9 | 03:20 to 04:20 | pagetoken, one long load per page: the page's token as `embed` without the device id and as the page asks, on the same channel at once (Firefox and Brave, logged out, no Purple) |
| 10 | 04:22 to 05:00 | pagetoken (control, `popout`, `embed` without the device id in turn; Firefox and Brave, logged out, no Purple); cold on two channels |
| 11 | 05:10 to 05:30 | weaver hosts and paths during midrolls (no browser) |
| 12 | 05:35 to 06:15 | pagetoken, seven token types without the device id (Firefox on /channel-bl, Brave on part 6's first channel; logged out, no Purple) |
| 13 | 06:05 to 06:35 | pagetoken, as the page asks, `embed` and `frontpage` without the device id (Firefox and Brave, logged out, no Purple; one channel per browser) |
| 14 | 06:38 to 11:48 | pagetoken every hour for 6 hours, as the page asks and `embed` without the device id (Firefox and Brave, logged out, no Purple; one channel per browser) |

A read is clean when its playlist answered 200 with live segments, no ad segment and no `stitched` line.

## Token flags

| Survey | Combinations | Tokens | Flags |
| --- | --- | --- | --- |
| Firefox, logged out, 03:05, /channel-cl | 356 | 320 (36 refused: 400, Client-IDs not accepted) | `show_ads: true`, `server_ads: true`, `hide_ads: false` on 320 of 320 |
| Firefox, logged in, 04:33, /channel-cm | 374 | 338 (36 refused) | the same on 338 of 338 |
| Brave, logged out, 04:35, /channel-ci | 356 | 320 (36 refused) | the same on 320 of 320 |

Combinations: 18 player types by 16 platforms with the page's headers, and the known types with the header sets
`page`, `anon` (logged in, no `Authorization`), `signedOut`, `bare` (a Client-ID alone: web, Android, TV), the html5
backend, usher v1 and usher parameters replaced (`platform`, `player_type`, `supported_codecs`). The iOS and mobile
web Client-IDs tried were refused.

## Clean reads while the page listed a break

Breaks: runs of rounds (one every 5 s) in which the page's playlist listed ads, on one channel, with no gap over 20 s.

| Arm | Breaks (seconds in them) | Archive of the broadcast | Best backup combinations |
| --- | --- | --- | --- |
| Firefox, logged out | 26 (679 s) | 142 of 142 | the variants of the steady `site@web` session 20 to 21 of 71 to 103; `site@web/page` 21 of 160 |
| Brave, logged out | 18 (1139 s) | 228 of 228 | `autoplay@android/page` 60 of 241; the other types 17 of 102 |
| Firefox, logged in | 11 (177 s) | 32 of 32 | `picture-by-picture@web/page` steady 45 of 45, fresh 70 of 70, pool 9 of 9; `picture-by-picture@android/page` steady 19 of 19, fresh 30 of 30 |

Logged out, 22 of the 44 breaks had a clean backup read: in 12 the first came within 5 s of the page's last round in
the break, in 10 it came 24 to 155 s before it. No combination (type, platform, header set, Client-ID, backend, usher
path or parameter, variant, audio only) was clean through every break logged out. The archive was clean on every read in every arm (F-62, T-870).

## Own prerolls and the volume of tokens

New sessions asked outside a page break, whether their first playlist listed a preroll of their own:

| Arm | Channel | Tokens | With a preroll |
| --- | --- | --- | --- |
| Survey, Firefox, logged out, 03:05 to 03:06 | /channel-cl | 320 | 245: 61 of the first 120 asked, 184 of the next 200 |
| Survey, Firefox, logged in, 04:33 | /channel-cm | 338 | 0 |
| Burst probes, Firefox, logged out, once a minute 04:03 to 05:10 | /channel-ci | 160 | 0 |
| Bursts of 150, Firefox, logged out, 04:33 and 04:53 | /channel-ci | 300 | 0 (30 asked during the page's midroll listed that midroll) |

New Firefox profile per load, logged out, whether the page's first playlists listed ads:

| Phase | Loads | With a preroll |
| --- | --- | --- |
| Light, 03:12 to 04:31 | 19 | 6 |
| Heavy, 04:33 to 05:08 | 15 | 7 |

Per channel the result repeated across both phases: /channel-cl 3 of 3 loads, /channel-cm 0 of 3, /channel-ci 0 of 3,
two other channels 2 of 2, two 0 of 2, one 1 of 2.

The 300 tokens of the bursts brought no preroll to the probe sessions or to the next fresh-profile loads on a channel
without prerolls. On /channel-cl, a channel with a preroll at every load, the share of new sessions with a preroll
was higher after the first 120 tokens of the survey; the survey asked the combinations in a fixed order, so the count
of tokens and the combination are not separated there.

## Not separated

Every arm ran from one IP address; the logged-in arms used one account. An effect counted per IP or per account over
hours or days is not visible in these runs.

## Part 3

### Volume of tokens

Probes: four new sessions a minute (`site@web/page`, `site@web/signedOut`, `embed@web/page`, `autoplay@android/page`),
each playlist read once 3 s after its token. Bursts: 150 tokens in about 3 min, random over 20 combinations, every
20 min of the heavy phase, in both browsers at the same minutes. A session counts as having its own preroll when its
first playlist listed ad segments while the page listed none.

| Arm | Channel | Phase | Sessions read | With their own preroll |
| --- | --- | --- | --- | --- |
| Brave | /channel-cn | light, 10:45 to 11:14 | 112 probes | 80 |
| Brave | /channel-cn | heavy, 11:15 to 12:09 | 192 probes | 147 |
| Brave | /channel-cn | heavy, bursts at 11:15, 11:35, 11:55 | 450 | 447 |
| Brave | /channel-cp | heavy, 12:13 to 13:14 | 208 probes | 0 |
| Brave | /channel-cp | heavy, bursts at 12:15, 12:35, 12:56 | 375 | 0 |
| Brave | /channel-cp | light, 13:15 to 14:14 | 232 probes | 0 |
| Firefox | /channel-cq | light, 10:45 to 11:05 | 76 probes | 0 |
| Firefox | /channel-co | light, 11:09 to 11:14 | 24 probes | 0 |
| Firefox | /channel-co | heavy, 11:15 to 12:46 | 288 probes | 0 |
| Firefox | /channel-co | heavy, bursts at 11:15 to 12:35 (five) | 750 | 0 |

Sessions asked while the page listed a midroll are left out of the table: 36 of 44 probes and 45 of 75 burst tokens
listed that midroll. /channel-co went offline at 12:47 (the master answered 404 from then on); the page stayed open
on another channel, so that arm's sixth burst and its light phase after it have no reads.

On /channel-cn the share of probes with their own preroll was 71% before the bursts and 77% during them. By
combination, over both phases:

| Combination | Probes, page listing no ad | With their own preroll |
| --- | --- | --- |
| `embed@web/page` | 76 | 76 |
| `site@web/signedOut` | 76 | 76 |
| `site@web/page` | 76 | 72 (the 4 without came in the first 5 min after the page's own preroll) |
| `autoplay@android/page` | 76 | 3 (the first probe after each burst, 5 s after its last token) |

In the three bursts on /channel-cn, `autoplay@android/page` listed a preroll in 20 of 23 sessions; the other 19
combinations in 427 of 427.

New Firefox profile per load, logged out, one of the directory's top 20 channels every 150 s:

| Phase | Loads that played | With a preroll |
| --- | --- | --- |
| Light, 10:45 to 11:14 | 12 | 9 |
| Heavy, 11:15 to 13:14 | 47 | 34 |
| Light, 13:15 to 14:13 | 24 | 16 |

28 channels were loaded twice or more: 19 had a preroll at every load, 5 at none, 4 at some.

### Logged in, 10:45 to 13:35

9 page breaks with a roll type (3 prerolls, 6 midrolls) on 9 channels. The steady `picture-by-picture@web/page` session
listed the same ad segments as the page in 8 of them, from the first round; in parts 1 and 2 (03:00 to 05:10, the
same account) it was clean in every break (B-065: clean overnight, with ads in the afternoon). The archive answered
without ad segments on 45 of 45 reads in the 6 breaks whose channel had one being recorded.

### The archive across the watch arms

99 channel visits in parts 1 to 3: the newest archive was being recorded in 68, was an earlier broadcast in 24 and
there was none in 7. Of the 68 archive masters asked, 63 answered 200, 4 answered 403 and 1 token failed.

## Part 4

### A session's own preroll and the sessions asked around it

`order` arm, logged out, one page per browser on a channel whose new `embed@web/page` session started with its own
preroll: Brave on /channel-cr from 14:38 to 16:58, Firefox on /channel-cs from 14:44 to 15:17 and on /channel-ct from
15:25 to 16:59. 15 other channels were left after one `embed@web/page` session without a preroll. A step starts at
least 60 s after the last token, with the page listing no ad for 20 s. The target is a new `autoplay@android/page`
session, read 3 s after its token and every 5 s up to 38 s; the trigger is a new `embed@web/page` session.

| Step | Steps (trigger listing a preroll, page listing no ad) | Target without ad segments at every read |
| --- | --- | --- |
| Target alone | 17 | 17 |
| Target and trigger asked at once | 18 | 18 |
| Target 5 s after the trigger | 17 | 16 |
| Target 10 s after the trigger | 16 | 16 |
| Target 20 s after the trigger | 15 | 15 |
| Target 40 s after the trigger | 16 | 16 |
| Target 5 s after a trigger whose playlist was never read | 16 | 15 |
| Target 5 s after an `embed@web/signedOut` trigger | 8 | 8 |
| Target 5 s before the trigger | 15 | 15, the reads after the trigger's token included |
| Twelve targets 3.5 s apart | 16 runs, 192 sessions | 192 |

The two targets with ad segments listed a `MIDROLL` from their first read, the channel's own. Two steps ran with the
page in a midroll: one target listed it from its first read, the other after 14 clean reads, at the round the page
did. Part 3's bursts (150 tokens of 20 combinations, 1.2 s apart) had `autoplay@android/page` with a preroll in 20 of
23 sessions on /channel-cn; twelve of that combination in a row had none here.

The trigger by header set, page listing no ad, on the three channels:

| Trigger | Sessions | With their own preroll |
| --- | --- | --- |
| `embed@web/page` | 105 | 101 |
| `embed@web/signedOut` (a new device id) | 9 | 8 |
| `embed@web/bare` (the Client-ID alone, no device id) | 7 | 0 |

One session of other combinations at a time, page listing no ad:

| Combination | Sessions | With their own preroll |
| --- | --- | --- |
| `autoplay@android/page` | 17 | 0 |
| `autoplay@android/signedOut` | 3 | 0 |
| `autoplay@android/bare` (the android Client-ID) | 2 | 0 |
| `autoplay@web/page` | 3 | 3 |
| `autoplay@ios/page`, `autoplay@firetv/page` | 2 each | 2 each |
| `site`, `embed`, `picture-by-picture`, `frontpage`, `popout`, `channel_home_live`, `mobile_web`, `dashboard` with platform `android`, the page's headers | 2 each | 2 each |
| `picture-by-picture@web/page` | 2 | 2 |
| `frontpage@web/page`, `site@web/page` | 1 each | 1 each |

### Sessions asked at the page's own preroll

`prebreak` arm: a new temporary profile per load, logged out, Firefox and Brave, the directory's top channels with the
channels that had given a preroll picked more often. 241 loads played on 72 channels; 179 began with a preroll (96 of
133 on Firefox, 83 of 108 on Brave). A preroll at every load on 26 channels, at some on 7, at none on 39. The page
listed ad segments for 60 s (median; 30 to 145 s), which includes the time the ad block stays in the window after the
last ad (B-066). One arm per break, in turn; each session read at once and every 5 s until the page listed no ad for
15 s. Seconds count from the round the page's break was seen.

| Arm | Sessions first read in the page's break | Without ad segments at that read | First live segment of the others (median) |
| --- | --- | --- | --- |
| `autoplay@android/page` at once | 21 | 0 | 35 s |
| `autoplay@android/signedOut` at once | 20 | 0 | 35 s |
| `autoplay@android/bare` at once | 21 | 0 | 60 s |
| `autoplay@web/page` at once | 20 | 0 | 55 s |
| `autoplay@android/page` 20 s in | 20 | 0 | 55 s; none while read in 7 |
| `autoplay@android/page` 35 s in | 18 | 7 | 100 s; none while read in 2 |
| `embed@web/page` 35 s in | 18 | 9 | 80 s; none while read in 5 |
| The four burst probes at once | 72 | 0 | 65 s |
| 24 combinations of the watch arm at once | 456 | 0 | 55 s; none while read in 24 |

A session asked in the break started with 3 ad segments and no live one, and its live segments came 30 s or more
after its own token: asked 20 s in, at 55 s (median), while the page dropped its ad block at 60 s (median). Of the 36
sessions asked 35 s in, the 16 without ad segments were on 7 channels (16 of 19 sessions there); the 17 on 9 other
channels and the 3 others started a preroll whose live segments came 50 to 100 s after the break was seen, or not
while read (7).

### Sessions asked with no page open

`cold` mode, 17:05 to 17:20: no browser; from Python with the Client-ID alone (no device id, no cookie), on 16 channels
that had given a preroll at every load in the `prebreak` arm, four new sessions per channel 23 s apart (the order
turned per channel), each playlist read at once and every 5 s for 20 s.

| Combination | Sessions | With their own preroll |
| --- | --- | --- |
| `autoplay@android` (android Client-ID) | 32 | 0 |
| `embed@web` (web Client-ID) | 16 | 0 |
| `site@web` (web Client-ID) | 16 | 16 |

In the `order` arm, in the page, `embed@web` with the page's headers listed its own preroll in 101 of 105 sessions,
with a new device id in 8 of 9, and with the Client-ID alone in 0 of 7.

## Part 5

### The page's own token request rewritten

`pagetoken` mode, 19:07 to 20:48, logged out, a new temporary profile per load, no Purple: a preload in the page
rewrites the page's `PlaybackAccessToken` request before it leaves. 16 channels that had given a preroll at every
load in part 4, 8 per browser, one variant per load in turn on each channel:

| Variant | Request |
| --- | --- |
| control | as the page makes it (`site`, the page's headers and cookies) |
| embed | `playerType` `embed` |
| strip | without `Device-ID`, `X-Device-Id`, `Client-Integrity` and `Client-Session-Id`, credentials omitted |
| embedStrip | both |

A load counts as a preroll when the page's first playlists, within 12 s of the first, listed ad segments. 58 loads on
7 channels are left out (14 or 15 of each variant): their page fetched a playlist of 1,300 to 3,745 segments
without a roll type and without the `live` title.

| Variant | Loads that played | With a preroll | Video advancing over the next 45 s |
| --- | --- | --- | --- |
| control | 26 | 26 | 26 |
| embed | 27 | 24 | 22 |
| strip | 26 | 26 | 22 |
| embedStrip | 26 | 0 | 26 |

embedStrip loads had no preroll on each of the 13 channels left, in both browsers (12 on Brave, 14 on Firefox); the
three embed loads without one were on one channel. No load listed a midroll in the 60 s watched after it. The
`embed` master lists the same renditions as `site` (checked on three channels from Python).

### Sessions with the Client-ID alone at the page's preroll

`prebreak` arms on 9 channels, 19:08 to 20:48. Most loads found the channel offline (the master answered 404) and
are left out; 16 breaks with a live master remain.

| Arm | Breaks | Sessions without ad segments at their first read in the break |
| --- | --- | --- |
| bareEmbed: `embed@web`, `autoplay@android`, `site@web` with the Client-ID alone, asked in the page | 11 | 0 of 33 |
| pyBare: the same three asked from Python (another connection, no cookie, same address) | 5 | 0 of 15 |

Outside the page's break the same requests from Python had no preroll for `embed` and `autoplay@android` (part 4,
cold).

## Part 6

### Which part of the page token rewrite removes the preroll

`pagetoken` mode with `--variants r6`, 20:52 to 22:21, logged out, a new temporary profile per load, no Purple, 45 s
watched after the first playlist. 10 channels that had given a preroll at every load, 5 per browser:

| Variant | Request |
| --- | --- |
| control | as the page makes it |
| popout | `playerType` `popout` (what Purple's F-12 asks) |
| popoutStrip | `popout`, without `Device-ID`, `X-Device-Id`, `Client-Integrity` and `Client-Session-Id`, credentials omitted |
| embedStrip | `embed`, the same headers removed, credentials omitted |
| embedNoDevice | `embed`, without `Device-ID` and `X-Device-Id`; the other headers and the cookies kept |
| embedOmit | `embed`, credentials omitted; every header kept |

Left out: loads whose page fetched no playlist (one channel offline, 3 or 4 per variant) and loads with a playlist of
over 60 segments without a roll type (one channel, 2 or 3 per variant).

| Variant | Loads | With a preroll | Video advancing over the 45 s | Height at the end |
| --- | --- | --- | --- | --- |
| control | 23 | 23 | 23 | 1080 in 16, 720 in 7 |
| popout | 24 | 24 | 24 | 1080 in 19, 720 in 5 |
| popoutStrip | 24 | 10 | 23 | 720 in 23 |
| embedStrip | 26 | 0 | 26 | 720 in 26 |
| embedNoDevice | 26 | 0 | 26 | 720 in 26 |
| embedOmit | 25 | 22 | 24 | 720 in 24 |

embedNoDevice and embedStrip had no preroll on each of the 8 channels, in both browsers. embedOmit had one on 7 of
8 channels (3 of 3 loads on each); popoutStrip on 7 of 8, in 10 of 24 loads. Three loads (control, popout,
popoutStrip) listed a MIDROLL instead of a PREROLL.

The `site`, `embed` and `popout` tokens asked from Python on three of these channels carry the same flags and limits
(`maximum_resolution` `FULL_HD`, `maximum_video_bitrate_kbps` 12500) and their masters list the same renditions. The
lower height at the end of the `embed` and stripped loads is the player's choice; it was not looked into further.

## Part 7

### Purple with F-63 on twitch.tv

`probes/page_token_purple_probe.py`, logged out, a new temporary profile per load, Purple with `debug` on, 60 s
watched per load, the build turning per channel. The channels are part 6's (4 per browser after one that offers its
streams to subscribers only); one or two went offline during the runs. Builds:

| Arm | Build | The page's token |
| --- | --- | --- |
| on | this tree (F-63 on by default) | `embed`, no device id headers |
| off | the 2.9.0 release | `popout` (F-12) |
| curoff | this tree with F-63's default turned off in the bundle and the setting off (F-61, F-62 in) | `popout` (F-12) |

The page sends its token request before the content script's settings reach it, so the setting alone does not turn
F-63 off for the first token: the `curoff` bundle has its default changed. A preload under Purple's hook recorded the
token requests as they left: the first one was `embed` without a device id in every `on` load and `popout` with one in
every other load.

Left out: loads where the page asked no token after the page's own (the channel offline; 32 in the first run, 41 in
the second) and loads on the subscribers-only channel (17).

| Run | Browser | Arm | Loads | Purple's adDetected within 20 s | Video started | Started within 5 s | Mean start (s) | Token requests per load |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 22:35 to 00:05 | Firefox | off | 24 | 24 | 0 | 0 | - | 120 |
| 22:35 to 00:05 | Firefox | on | 26 | 0 | 26 | 26 | 3.7 | 12 |
| 22:35 to 00:05 | Brave | off | 27 | 27 | 21 | 5 | 27.8 | 87 |
| 22:35 to 00:05 | Brave | on | 26 | 0 | 26 | 26 | 3.0 | 12 |
| 00:07 to 01:20 | Firefox | off | 11 | 11 | 0 | 0 | - | 119 |
| 00:07 to 01:20 | Firefox | curoff | 12 | 12 | 6 | 0 | 6.8 | 34 |
| 00:07 to 01:20 | Firefox | on | 12 | 0 | 12 | 12 | 3.4 | 12 |
| 00:07 to 01:20 | Brave | off | 17 | 17 | 13 | 1 | 33.5 | 84 |
| 00:07 to 01:20 | Brave | curoff | 16 | 16 | 14 | 6 | 16.2 | 29 |
| 00:07 to 01:20 | Brave | on | 18 | 0 | 18 | 18 | 3.1 | 12 |

In the Firefox loads with a preroll and no archive in use, the video stayed at `currentTime` 0 and `readyState` 1 for
the 60 s while Purple inserted blank segments (27 to 29 per load), and Purple's `adDetected` went on to the end of the
60 s. The 6 `curoff` Firefox loads that played used the archive (F-62) on one channel; on the other the archive's
master answered 403 (subscribers only), and its 6 loads did not start. On Brave, 11 of the 14 `curoff` loads that
played used the archive; the others started 1 to 3 s after Purple's last `adDetected` (31 to 36 s into the load).

### The same comparison on a second machine

23:44 to 01:00, a Mac (macOS 14, arm64) on the same public address, Firefox and Brave, `on` and `off` only, ten
channels none of which the Linux runs used (five per browser), 60 s per load. Records copied on 2026-12-11 into the
recordings folder's `mac/`.

| Browser | Arm | Loads | Purple's adDetected within 20 s | Video started | Started within 5 s | Token requests per load |
| --- | --- | --- | --- | --- | --- | --- |
| Firefox | off | 36 | 8 | 36 | 30 | 25 |
| Firefox | on | 37 | 0 | 37 | 37 | 12 |
| Brave | off | 27 | 9 | 21 | 21 | 43 |
| Brave | on | 28 | 0 | 28 | 28 | 12 |

With `off`, two channels had a preroll at every load (7 of 7 on Firefox; 6 of 6 on Brave, none of which started) and
the other eight at 0 to 2 per channel; with `on`, the same two channels had none (0 of 7 and 0 of 5).

### Prerolls watched 180 s

01:25 to 01:52, `curoff` only, 180 s per load, two channels per browser. On the Firefox channel without an archive,
the page's preroll lasted 44 to 60 s (Purple's `adDetected` from 3 s to 47 to 63 s) and the video started at the
second the detection ended, after F-37's restart (4 of 4 loads with a preroll; the fifth had none and started at
3 s). The other Firefox channel was offline. On Brave, one channel without an archive had prerolls ending at 32 to
69 s: 2 loads started at 63 and 65 s, 2 did not start in the 180 s after F-37's restart at 32 and 34 s. The other
Brave channel had the archive: started at 5 s in 4 of 4 loads.

### The page's token logged in

`free_stream_probe.py pagetoken --variants r7 --profile login-copy`, Firefox, 22:35 to 00:05, no Purple, 6 channels
(control, `popout`, `embed` without the device id headers, in turn): 104 loads, none with a roll type in the page's
playlists in any variant. The probe's ad count (segments without the `live` title) does not apply to these loads: the
page's playlists listed thousands of such segments without a roll type or a stitched line. The logged-in effect of
the change was not measured.

## Part 8

### Loads that did not start after F-37's restart

In part 7's 180 s loads, 2 Brave loads on one channel did not start after F-37's pause and play at the end of a
30 s preroll; the restart had come while the `<video>` had nothing loaded (`readyState` 0), and the worker saw no
playlist request after it. A page change was tried: Purple's pause not sent while the `<video>` has nothing loaded.
Runs, 02:00 to 03:00, this tree with F-63 off, the change on and off in turn, 180 s per load:

| Browser | Channel | Loads | With a preroll | Started |
| --- | --- | --- | --- | --- |
| Firefox | the channel whose archive answers 403 | 10 (5 each way) | 10 | 10, at the end of the preroll (46 to 66 s) |
| Brave | the channel of part 7's two loads | 9 | 1 | 0 |

8 Brave loads on that channel had no preroll, no pause or play from Purple and did not start either. Without Purple
(`free_stream_probe.py pagetoken`, Brave headless, 03:05), 3 of 3 loads on that channel did not start: the video
stayed at `currentTime` 0 and `readyState` 0. The change was taken out; the other channels started at the end of
their prerolls on both browsers.

## Part 9

### Midrolls on the `embed` session without the device id

03:20 to 03:47, logged out, no Purple, 4 channels with frequent midrolls (/channel-br, /channel-be on Firefox;
/channel-bs, /channel-bp on Brave). Per channel, one page with its token asked as `embed` without `X-Device-Id` and
`Device-ID`, and one page as it asks its token (39 to 45 s later; the first page's session already open
when the second loaded); each watched 25 min, a round every 5 s. Times below are seconds from the first page's load.

| Channel | Page as it asks: ad runs | `embed` without the device id: ad runs |
| --- | --- | --- |
| /channel-br | MIDROLL 50 to 185 (at its load), PREROLL 500, MIDROLL 681 to 741, 1006 to 1132, 1492 to 1547 | MIDROLL 1014 to 1139, 1505 to 1510 |
| /channel-be | MIDROLL 52 to 142 (at its load), PREROLL 1279, MIDROLL 1289 to 1444 | none |
| /channel-bs | MIDROLL 303 to 488, 788 to 969, 1269 to 1454 | MIDROLL 308 to 493, 783 to 969, 1264 to 1449 |
| /channel-bp | POSTROLL 1048 to 1073 (the broadcast ended) | none |

On /channel-bs both sessions listed the same three midrolls. On /channel-br the `embed` session listed the last two
of the four midrolls the other page listed; on /channel-be it listed none of its two. The single-round PREROLL lines
came inside the other page's session, not at a load.

### Three sessions without the device id on one channel

03:37 to 04:20, 3 channels (/channel-bs on Brave; /channel-be and /channel-bl on Firefox). Per channel, three pages
with the token asked as `embed` without the device id headers, 45 s apart, then one page as it asks its token; each
watched 40 min. Seconds from the first page's load:

| Channel | Page as it asks (loaded at) | `embed` without the device id: pages loaded at 0, 43 to 45, 90 to 94 |
| --- | --- | --- |
| /channel-bs | 134: MIDROLL at 292, 777, 1258, 1739, 2216 (180 to 190 s each) | each listed the same five midrolls |
| /channel-bl | 136: PREROLL 141 to 196; MIDROLL at 683, 1164, 1645, 2126 | each a PREROLL at its load (55 s); each listed the same midrolls, and one more at 195 to 411 |
| /channel-be | 125: PREROLL 130 to 185; MIDROLL 922 to 1098, 2286 to 2401 | the first listed 5 s of the first midroll; the other two listed it (939 or 944 to 1109); all three listed the second |

On /channel-bl the `embed` pages without the device id had a preroll at their loads, the first of them with no other
page open on the channel.

## Part 10

### The `embed` token without the device id, a day later on the same channels

04:22 to 04:52, logged out, no Purple, a new profile per load, 45 s watched: three of part 6's channels still live
and /channel-bl (part 9b).

| Channel | As the page asks | `popout` | `embed` without the device id |
| --- | --- | --- | --- |
| part 6 channel 1 (Firefox) | 6 of 6 with a preroll | 6 of 6 | 0 of 6 |
| part 6 channel 2 (Brave) | 5 of 5 | 5 of 5 | 0 of 5 |
| part 6 channel 3 (Brave) | 4 of 4 | 5 of 5 | 0 of 5 |
| /channel-bl (Firefox) | 5 of 5 | 6 of 6 | 6 of 6 |

The `embed` tokens of /channel-bl and of part 6's first channel, asked from Python with the Client-ID alone, carry the
same fields and values apart from the channel. Sessions asked from Python with the Client-ID alone, 30 s apart
(cold, 04:55 to 05:00): `autoplay@android` had a preroll of its own in 2 of 2 on each channel (0 of 32 at 17:05 the
day before); `embed@web` in 1 of 1 on /channel-bl and 0 of 1 on the other.

## Part 11

### A midroll's media playlist on other hosts and paths

`probes/weaver_host_probe.py`, 05:10 to 05:30, no browser, logged out, the Client-ID alone, /channel-bs and
/channel-bl: a `site@web` session read every 5 s on its own playlist host; while it listed ad segments, the same
opaque path read on the other playlist hosts seen in the masters of 30 live channels (three hosts in all), without
`.m3u8`, with `/v2/` in place of `/v1/` and without `/v1/`.

| Request | Reads while the session listed ads (188) |
| --- | --- |
| another playlist host | 403 on 376 of 376 |
| without `.m3u8` | 200 with the same ad segments, 188 of 188 |
| `/v2/` | 404, 188 of 188 |
| without `/v1/` | 404, 188 of 188 |

## Part 12

### Other token types without the device id

05:35 to 06:15, logged out, no Purple, a new profile per load, 30 s watched, seven variants in turn: the page's token
as it asks, and without `X-Device-Id` and `Device-ID` as `embed`, as the page's own type (`site`), `frontpage`,
`mobile_web`, `channel_home_live` and `dashboard`.

| Variant | /channel-bl (Firefox): with a preroll | Part 6's first channel (Brave): with a preroll |
| --- | --- | --- |
| as the page asks | 10 of 10 | 8 of 8 |
| `embed` without the device id | 10 of 10 | 7 of 7 |
| `site` without the device id | 10 of 10 | 7 of 7 |
| `frontpage` without the device id | 10 of 10 | 0 of 7 |
| `mobile_web` without the device id | 10 of 10 | 2 of 7 |
| `channel_home_live` without the device id | 10 of 10 | 4 of 7 |
| `dashboard` without the device id | 10 of 10 | 2 of 7 |

Every load played. On part 6's first channel the `embed` token without the device id had no preroll in 6 of 6 loads
at 04:22 to 04:52 (part 10) and had one in 7 of 7 from 05:35. The run did not separate the hour from the volume of
loads made from this address since 2026-12-10.

## Part 13

### `embed` and `frontpage` without the device id on four channels

06:05 to 06:35, logged out, no Purple, a new profile per load, 30 s watched, one channel per browser process.

| Channel | As the page asks: with a preroll | `embed` without the device id | `frontpage` without the device id |
| --- | --- | --- | --- |
| part 6 channel 2 (Firefox) | 13 of 14 | 0 of 14 | 2 of 14 |
| /channel-be (Firefox) | 15 of 15 | 3 of 15 | 4 of 14 |
| part 6 channel 3 (Brave) | 12 of 13 | 2 of 12 | 6 of 12 |
| /channel-bs (Brave) | 4 of 12 | 4 of 12 | 5 of 11 |

Every load played.

## Part 14

### `embed` without the device id, hour by hour

06:38 to 11:48, logged out, no Purple, a new profile per load, 30 s watched; each hour, 10 min of loads alternating the
page's token as it asks and the `embed` token without the device id, one channel per browser process. Loads with a
preroll, `embed` without the device id:

| Channel | 06:38 | 07:38 | 08:38 | 09:38 | 10:38 | 11:38 | As the page asks, all hours |
| --- | --- | --- | --- | --- | --- | --- | --- |
| part 6 channel 1 (Brave) | 7 of 7 | 6 of 7 | 7 of 7 | 7 of 7 | 7 of 7 | 7 of 7 | 40 of 42 |
| part 6 channel 2 (Firefox) | 0 of 7 | 0 of 7 | 0 of 7 | 0 of 7 | 0 of 7 | 0 of 7 | 48 of 48 |
| part 6 channel 3 (Brave) | 1 of 6 | 3 of 6 | 1 of 6 | 3 of 6 | 1 of 6 | 0 of 6 | 41 of 42 |
| /channel-be (Firefox) | 0 of 7 | 2 of 8 | 1 of 8 | 0 of 7 | 2 of 8 | 0 of 7 | 48 of 48 |

In all: `embed` without the device id 55 of 165 loads with a preroll (15 of 123 without part 6 channel 1), as the page
asks 177 of 180. Part 6 channel 1 had no preroll with `embed` without the device id at 0 of 16 loads until 04:52
(parts 7 and 10) and a preroll at 41 of 42 from 05:35 on.

