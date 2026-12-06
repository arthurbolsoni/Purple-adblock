# Backups of a logged-in viewer at prerolls, and the page's own fetch wrapper (T-838, #113)

Date: 2026-11-27. Firefox 161.0 (Linux, the reporter's version), Purple 2.8.0. Probe:
[`logged_in_backups_probe.py`](probes/logged_in_backups_probe.py). Recordings in `~/purple-recordings/2026-11-27-t838/`.

## The report

Issue #113: with Firefox 161 on Windows, logged in to Twitch, Purple 2.8.0 (extension and userscript alike), the player
loads at prerolls and midrolls until the break ends. The log of a preroll on `/channel-au`: first every backup type
`noMaster` 5 to 7 ms after the break started (no type had its token yet), then, after the player's quality went from
360p to 480p, every type `ads` 0.6 to 1.4 s after the start. With no clean backup the page's playlist reached the player
with its ad segments answered by the blank segment (F-14), which holds no media. A user of Brave's scriptlet reported
the same on Firefox the same week (`ryanbr/TwitchAdSolutions#268`, video-swap-new v55, logged in: "doesn't show
anything during ad breaks", every poll stripped).

## Backups with and without Authorization

On the logged-in test profile, record mode (no Purple, so the page's player got Twitch's breaks), 18 channel loads, 14
live (the four channels of #113 and #114 were offline: usher 404). At each load, from the page, every backup type of
F-09 asked for a token with three sets of headers at the same moment, and each token's 480p (else first) media playlist
was read every 5 s for 40 s:

- A: the headers of the page's GQL requests (`Authorization`, device id, client version and session), as Purple sends
  them (F-05) and as Brave's scriptlet does;
- B: the same without `Authorization`;
- C: `Client-ID` alone.

Every token came back (98 per set), all with `server_ads` and `show_ads` true; A's named the viewer, B's and C's no one.
Types whose playlist listed ad segments in any of the 8 reads:

| | site | popout | frontpage | mobile_web | embed | picture-by-picture | autoplay |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A, 2 loads with the page in a preroll | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 0/2 | 0/2 |
| B, the same 2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 0/2 |
| C, the same 2 | 2/2 | 2/2 | 2/2 | 2/2 | 0/2 | 2/2 | 0/2 |
| A, 12 loads without | 0/12 | 0/12 | 0/12 | 1/12 | 2/12 | 0/12 | 0/12 |
| B, the same 12 | 2/12 | 2/12 | 2/12 | 2/12 | 2/12 | 2/12 | 0/12 |
| C, the same 12 | 4/12 | 4/12 | 3/12 | 4/12 | 0/12 | 4/12 | 0/12 |

Leaving `Authorization` out gave more backups with ads, not fewer. At the two prerolls the web types had ads for the
whole 40 s in every set; `autoplay` (android, 360p) had none in any load or set, and `picture-by-picture` none with the
viewer's headers. In the reporter's log `picture-by-picture` and `autoplay` had ads too, so that preroll had no clean
source at all, and the player had nothing to play until it ended, as with Brave's scriptlet.

## The usher query of the backups

Purple asks for each backup's master with the page's own usher query, `token`, `sig` and `p` replaced (F-08), and so
does Brave's scriptlet (`UsherParams`, `sig` and `token` replaced): both carry the page's `play_session_id` and `acmb`.
The probe's `usher` part read the page's usher request from inside its workers and, at each load, asked each type's
master four ways at once: the page's query as Purple does, the same without `play_session_id`, the same without `acmb`,
and the probe's own short query. 30 loads logged in (5 with a page preroll) and 30 logged out (9 with one): in every
load the four ways gave the same types with ads. At the logged-in prerolls the five web types had ads, and
`picture-by-picture` and `autoplay` none; at the logged-out ones the six types other than `autoplay` had ads and
`autoplay` none. The session parameters do not tie a backup to the page's break.

## A backup token kept through the page's preroll

The probe keeps each token for its 8 reads. At the 14 page prerolls of the `usher` part, the web types' tokens, asked
about 3 s after the load, got a preroll of their own: logged out clean at the first read and with ads from the second
(5 s later) on, logged in with ads from the first; it lasted to the last read (40 s) in 10 of the 14, and in the other
4 it ended one read after the page's. A backup kept on one token is not free of ads before the page is.

## Old and new tokens through a midroll (T-840)

`logged_in_backups_probe.py midroll`: one channel watched 40 minutes, a token per type asked at the start ("old") and
its playlist read every 5 s from then on; at the page's ad overlay a new token per type ("new"), both read until 30 s
after the overlay. Three sessions at once (one logged in, two logged out), 3 breaks: the logged-in session's preroll
and a midroll in each logged-out one, 13 and 20 minutes after the old tokens.

- At both midrolls the old tokens of the six types other than `autoplay` listed ad segments from 5 s before the page's
  overlay to 10 s after it was gone (`embed` and `picture-by-picture` to the end of the reads): the midroll reached
  every session of the channel at once.
- The new tokens listed ad segments from their second read to the end of the reads, past the old ones.
- `autoplay` listed none, old or new. At the logged-in preroll `picture-by-picture` and `autoplay` listed none, old or
  new; the other five did.

A token kept from before a break is not free of ads during it, and a new one inside it is no better; `autoplay`
(platform `android`) was the one source of the seven free of ads at every break measured that day.

A second run with `site` and `picture-by-picture` also asked with `android` and `ios` (three logged-out sessions, 2
midrolls with tokens 5 and 28 minutes old, and a preroll): `picture-by-picture` with `android` or `ios` listed no ad
segment, old or new, like `autoplay`; `site` with `android` or `ios` listed them as `site` did.

## Type and platform

The token request has two variables for where the stream plays: `playerType` and `platform`. Purple and Brave's
scriptlet send `platform: web` for every type but `autoplay` (`android`). The probe's `backups --combos` part asked
each of the 7 types with `web`, `android` and `ios` (the page's headers), 21 tokens per load, and read each one's
playlist every 5 s for 40 s: 30 loads logged out (8 with a page preroll) and 30 logged in (29 live, 6 with a page
preroll). Every request gave a token (1,239); the token names the platform and the playerType it was asked with, and
its boolean flags are the same for the three platforms (`server_ads` and `show_ads` true).

Loads where the type's playlist listed ad segments in any read:

| | `web` | `android` | `ios` |
| --- | --- | --- | --- |
| logged in, 6 loads with a page preroll | 6 for every type but `picture-by-picture` (0) | 0 for every type | 0 for every type |
| logged in, 23 loads without | `embed` 4, the others 0 | 0 for every type | 0 for every type |
| logged out, 8 loads with a page preroll | 8 for every type | 8 for every type but `picture-by-picture` and `autoplay` (0) | 8 for every type but `picture-by-picture` (0) |
| logged out, 22 loads without | 2 to 8 | 2 to 8, `picture-by-picture` and `autoplay` 0 | 2 to 8, `picture-by-picture` 0 |

2026-12-06: logged in, the `android` and `ios` rows no longer hold; every type with them listed ad segments at the
page's prerolls and midrolls but `picture-by-picture`
([2026-12-06-android-backups-with-ads.md](2026-12-06-android-backups-with-ads.md), B-064).

`site` asked with `android` lists the variants `site` lists with `web` (up to 1920x1080, 2560x1440 on one channel);
`picture-by-picture` and `autoplay` list 640x360 with any platform.

## F-35

`androidBackups` (default on): two more backup types, `site@android` and `picture-by-picture@android` (Purple's name
for a playerType asked with `platform: android`, `stream/backup-type.ts`). Three Firefox 161 sessions with the build,
going from channel to channel for 20 minutes (`soak.py --hop 40 --debug`), with `site@android` after the web types
and before `picture-by-picture`:

| | breaks | backups given, by type | still picture in the breaks | picture |
| --- | --- | --- | --- | --- |
| logged in, F-35 | 6 | `site@android` 169, `embed` 37, `frontpage` 20, `site` 14, `popout` 11 | 0 s in 4 breaks given by `site@android` alone, 4.7 s and 0 s in the 2 given by web types | 1920x1080 or 2560x1440 |
| logged out, F-35 | 5 | `picture-by-picture@android` 158, `autoplay` 2 | 0 to 1.5 s in 4; 53.7 s in one (T-841) | 640x360 |
| logged out, `androidBackups` off | 4 | `autoplay` 99, `site` 29, `popout` 23, `frontpage` 12, others 4 | 0 to 1 s | 640x360 and 1280x720 |

Logged in, at the 4 prerolls the five web types were `ads` (the reporter's log of #113) and `site@android` clean: Purple
gave it 0.8 to 1.1 s after the first poll with ad segments and for the whole break, at the page's quality, with no blank
segment. The player's latency on it was the page's (median 2.05 s against 2.17 s; 3.4 to 3.5 s on the web backups). In
the other 2 breaks (a midroll running at the load, and one a few seconds after it) the web types came clean first and
each had ads a few seconds later: Purple went from one to the next, 6 changes in 25 s in one, 4.7 s of still picture and
a restart (F-28) in the other. `site@android` now goes first in the chain.

With `site@android` first (`soak.py --hop 90`, logged in, 18 minutes until the machine stopped the browsers): 4
breaks, 2 at loads and 2 midrolls (81 s and 59 s), every one given by `site@android` alone (145 polls), from 0.07 to
1.1 s after the first poll with ad segments, at 1920x1080 or 2560x1440, with no blank segment; still picture 0 s in
three and 3 s in one.

Logged out, `picture-by-picture@android` was clean at every break, the midroll of 106 s too, and once given it stays
first for the load (the pin, F-10): the breaks stay on one 360p source, where without F-35 they went between the web
types (720p, a few seconds each) and `autoplay` (360p), with 1 or 2 restarts each.

## The first poll of a preroll

In the reporter's log the first poll with ad segments came 0.76 s after the load, and every type was `noMaster` 5 to 7
ms after the break started: F-22 had asked the tokens at the load and none had come back, so `fetchm3u8ByStreamType`
found no master and the page's playlist went out with 8 ad segments blank at once. F-34 (`awaitPendingTokens`, default
on): a poll with ad segments first waits, 2 s at most, for the token requests in flight for the types with no master.
Two pairs of Firefox 161 sessions going from channel to channel (`soak.py --hop 40`, logged out, 20 minutes each), one
of each pair with F-34 off:

| | loads with a preroll | of them with ad segments blank before the first backup | blank segments | first backup after the first poll with ads |
| --- | --- | --- | --- | --- |
| F-34 on (2 sessions) | 5 | 0 | 0 | 0.21 to 0.92 s (`autoplay` 4, `site` 1) |
| F-34 off (2 sessions) | 8 | 1 | 3 | 0.21 to 0.71 s (`autoplay` 4, `site` 4) |

The sample is small: here a clean `autoplay` came back within a second at every preroll, so the case of #113 (no
type with a master yet at the first poll) came once in 13 prerolls.

## No clean backup at all

`soak.py --browser firefox --fake-breaks 90:40 --fake-backup-ads` on `/channel-ar` (TS), 12 minutes, two sessions at
the same time on one build: every playlist of the page and of every backup all ads for 40 s every 90 s, as in the
reporter's preroll. One with the defaults, one with `jumpBufferGaps` and `awaitPendingTokens` off:

| | still inside the 40 s breaks | back to playing after the break ended (median, largest) |
| --- | --- | --- |
| F-33 and F-34 on | 34 to 37 s | 3.1 s, 9.1 s |
| both off | 30 to 36 s | 6.3 s, 11.3 s |

With no source free of ads the player has nothing to play for the break's length, with or without them. After it, F-33
moved over the hole the blank segments left (a 40 s hole, 0.5 s after the first media past it); the seconds left were
the Twitch player buffering about 5 s before it played on, and one F-24 restart.

## The `conflict` lines

Both logs of the reporter (#113, #114) have `conflict what=fetch when=after` and `what=xhr when=after`. With Purple alone
on Firefox 161 (a new profile, and the logged-in one) the same two lines came at the first load. After the load the
page's `XMLHttpRequest.prototype.open` was an obfuscated wrapper (`function(){var d=t();d.M[3]=arguments;...}`) set by
twitch.tv itself, and `window.fetch` was not Purple's hook either, though its source text was (the wrapper hands out
the source of the function it wraps). The page's token flags reached the log, so the calls went on through Purple's
hooks. Since T-838 a replaced hook counts as kept when calls reached it since the load before (`onCall`, `onOpen`).

## Results

- The loading at the reporter's breaks is the case with no clean backup among the seven types; leaving `Authorization`,
  `play_session_id` or `acmb` out of the backup requests does not give one.
- At a preroll right after a load, Purple gave blank segments before its tokens came back; with F-34 it waits for
  them, and fresh `autoplay` tokens were clean at all 16 page prerolls measured that day (7 logged in, 9 logged out).
- Asked with platform `android`, `site` had no ads for the logged-in viewer and `picture-by-picture` none logged out,
  at prerolls and midrolls; F-35 adds both to the chain, `site@android` first. Logged in, 8 of the 10 breaks of the
  two sessions with F-35 were given by `site@android` alone at the page's quality (all 4 with it first), where the
  web types were `ads` as in the reporter's log.
- With no clean source the player waits out the break, as with Brave's scriptlet; F-33 halves the wait after it (6.3 to
  3.1 s, median of 8 fake breaks).
- `ryanbr/TwitchAdSolutions#268` is the same report against Brave's scriptlet (Firefox, logged in, every poll
  stripped) with no answer from its maintainer; it confirms the symptom outside Purple and gives no fix to take.
- At a logged-in viewer's preroll, fresh `autoplay` tokens were clean every time here, and `picture-by-picture` ones
  with the viewer's headers.
- `conflict ... when=after` on twitch.tv was the page's own wrapper; the check no longer writes it when calls reach
  Purple's hooks.
- The holes the blank segment leaves in the player's buffer, and the stills they gave after the breaks, are in
  [2026-11-27-audio-hole-after-blank.md](2026-11-27-audio-hole-after-blank.md) (T-839, F-33).

## Open

- Whether the reporter's region or account gets ads on the `android` types too (their `autoplay`, asked with
  `android`, had): their log with the build, with the breaks' `backupTry` lines.
- The player that holds media at the start of a load and does not play it (T-841).
- The channels of #113 and #114 while live.
