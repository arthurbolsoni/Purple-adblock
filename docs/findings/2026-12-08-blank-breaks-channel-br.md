# Breaks with no clean backup on 2.8.1: the viewer log of `/channel-br` and the runs that tried to reproduce it

Date: 2026-12-08, 22:23 to 23:33 (UTC-3); levels 1 and 2 on 2026-12-09. Firefox 161.0 (Linux), headless. Builds: Purple 2.8.1 (the Firefox
Add-ons zip, `dist/purple-adblock-2.8.1-firefox.zip`) and the main branch build of 2026-12-07 (F-38 to F-58). Probe:
[`blank_break_probe.py`](probes/blank_break_probe.py) over the soak sessions; `e2e/soak.py --hide-in-breaks` (new) for
the hidden-tab arms.

```
PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u e2e/soak.py <session> --mode extension --browser firefox --build <build> \
  --channel /channel-br --minutes 25 --fake-breaks 150:70 --fake-backup-ads [--hide-in-breaks 5:40]
PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u e2e/soak.py <session> --mode extension|record [--debug] --browser firefox \
  [--build <build>] [--profile <copy of the logged-in profile>] --channel /channel-br --rotate 0 --minutes 50 --all-playlists
python docs/findings/probes/blank_break_probe.py ~/purple-recordings/2026-12-08-t862/t862-*
```

Recordings in `~/purple-recordings/2026-12-08-t862/`.

## The viewer's log

Purple 2.8.1 from Firefox Add-ons, Firefox 161 on macOS, settings at their defaults, `/channel-br`, 2026-12-08 17:56
to 18:46 (UTC-5). The viewer's words: "when purple is blocking an ad the screen goes black the whole time".

| Break start | Kind, roll, declared | Backup types | `breakEnd` |
| --- | --- | --- | --- |
| 17:56:16 | stitched preroll, 45 s | `picture-by-picture` clean at 582 ms | 74.4 s on `picture-by-picture` at 360p |
| 17:58:29 | csai, 30 s | none tried | 61.8 s |
| 18:01:53 (4th load in a minute) | stitched midroll, 141 s | all 9 with ads | 474.9 s, 52 blanked, `restart afterBlank` |
| 18:09:51 | stitched midroll, 135 s | all 9 with ads | 919.6 s, 10 blanked, `restart afterBlank` |
| 18:25:13 | stitched midroll, 124 s | all 9 with ads | 990.8 s, 23 blanked, `restart afterBlank` |
| 18:41:46 | stitched midroll, 30 s | none tried | 254.8 s, 2 blanked |

- From 18:01:53 to 18:46 the log is inside a break all the time: each break ends 2 to 3 s before the next one starts.
- The first of them ended 167 ms after a `quality` line (360p to 1080p60 at 18:09:48).
- `blanked` is far under one segment per 2 s of break; no `stall` and no `playerError` line.
- Every `load` has `worker=injected` (the player's worker ran Purple's code) and `conflict what=worker when=after`:
  at the check `window.Worker` was no longer Purple's class (2.8.1 compares it with its own class only), so another
  script wrapped it after Purple's bundle. The `xhr` line at the first loads is the false one T-844 removed after
  2.8.1.
- The midrolls start 8, 15.4 and 16.5 minutes apart. On this channel the runs below saw a stitched midroll every 8
  minutes, so breaks 2 and 3 each cover two of the channel's midrolls: Purple's break did not end between them.

## Runs

### Fake breaks with no clean backup

`--fake-breaks 150:70 --fake-backup-ads`: every 150 s the page's playlists reach Purple titled as ads for 70 s and
every backup playlist is all ads, so Purple gives blank segments (F-14). Logged out, 25 minutes on `/channel-br`, 2.8.1
and main, the tab in front and hidden (`--hide-in-breaks 5:40`: another tab in front from 5 s before each window to
40 s after it): 4 sessions, 40 windows.

- The player asked for its playlist all along, hidden or not: the longest gap between two polls from a window's start
  to 120 s after its end was 3.7 s.
- The `<video>` stood still for the whole of each window: the samples inside the windows show the same `currentTime`,
  `paused` true (Twitch's player pauses its `<video>` while it buffers), `readyState` 2 or 3. The blank segment holds no
  media, so this is the picture F-14 gives for as long as the ad lasts.
- 28 windows ended with the first playlist without blank segments within 2 s of the window's end and 2 at 6.3 and 7.2 s;
  each was followed by Purple's pause and play (F-37's restart) and the `<video>` played at the next sample. The other
  10 overlapped the channel's own stitched midrolls: blank segments went on 29 to 80 s after the window, as long as
  Twitch's ad and its held block (B-066) lasted.
- 2.8.1 and main did the same in these windows; with the tab hidden the restart played the `<video>` too.
- In 2.8.1's session the page's playlist after a real stitched ad of 16 segments (8 titled `FT|...`, 8 `Amazon|...`)
  kept `MEDIA-SEQUENCE` at 6622 for 32 s with them at the front and live segments queuing behind (B-066), then dropped
  them.

No window gave a break of minutes.

### Real midrolls on `/channel-br`

Three sessions logged in from 22:28 (copies of the logged-in test profile): 2.8.1, main, record mode.

- The page's playlist (every poll in `server.jsonl`, the texts with ad markers in `serverTexts.jsonl`) had the same
  midroll in the three sessions, on the `site` token (record mode) and on the `popout` one (F-12, 2.8.1 and main), at
  22:33, 22:41 and 22:49 (B-069): one poll with the announcement over live segments; the ad segments entering the
  window for 28 to 30 s; `MEDIA-SEQUENCE` held at the first ad segment while the playlist grew to 84 or 85 of them
  (about 2 minutes); the same playlist for 54 to 58 s, with no live segment behind; then the live window,
  `MEDIA-SEQUENCE` 97 higher, 12 past the number after the last ad segment. Ad segments for 210 to 213 s of every 8
  minutes. A `twitch-maf-ad` slot over live segments of 50 to 90 s came right before or after most midrolls.
- In 2.8.1's and main's sessions Purple gave the player a clean backup through these midrolls (the delivered
  playlists, `playlists.jsonl`, list live segments only).
- The two Purple sessions were stopped at 22:52 and started again logged out (with `--debug`). At their first load a
  stitched preroll: 2.8.1 tried its 9 types and all had ads at each of 10 tries, and gave blank segments from 22:52:32;
  Twitch held the 16 ad segments in the window from 22:53:00 to 22:53:29, F-37 restarted the player at the first
  playlist without them, and the `<video>` played from 22:53:31: 59 s with no media from Twitch's stream, black at a
  load, where the player has no frame to show yet. Main (the build of 2026-12-07, before T-862) gave blank segments
  from 22:52:41; `site@ps4` listed ads at its first 4 reads, was clean from 22:53:05 when its own session's ad was
  over, and was served until F-38 released the page's playlist at 22:53:11 (24 s of still picture). At 22:55 the channel ended its stream with a raid and the sessions went to other channels,
  with `twitch-maf-ad` slots only: no midroll with no clean backup was recorded on `/channel-br`.
- In 2.8.1's preroll the 16 held ad segments were counted again as blanked at two polls (`blankInserted 16` at
  22:53:00.57 and 22:53:02.77): the diagnostic log's `blanked` can count a held block more than once.

### Level 1: the recorded playlists through the worker (2026-12-09)

Every poll of the page's playlist in the record-mode session (915, 22:29 to 22:55) and in 2.8.1's logged-in session
(`popout` token, 713, 22:28 to 22:51), in order, through the worker of 2.8.1 (a worktree at `cf72de1`) and of main
(the working tree of 2026-12-09), each poll at its recorded time, with every backup type answering ads and each segment
of the given playlist fetched once; the clean polls, whose texts the recorder does not keep, rebuilt from
`server.jsonl`'s sequence and segment count. Probe: [`channel_br_replay_probe.ts`](probes/channel_br_replay_probe.ts).

```
TZ=America/Sao_Paulo SESSION=~/purple-recordings/2026-12-08-t862/t864-rec-real bun test ./docs/findings/probes/channel_br_replay_probe.ts
```

- 2.8.1 and main gave the same breaks (`adState` on to off), each ending at the first poll without ad segments or
  markers: from the record-mode session 393, 245, 93, 215 and 46 s, from 2.8.1's 61, 215, 217 and 169 s (the last cut
  by the end of the recording).
- A `twitch-maf-ad` slot right before or after a midroll is part of the same break (F-30): 22:31:33 to 22:38:05 joined
  a slot, the midroll and the slot after it. No break joined two midrolls: the page's playlist had clean polls between
  them in both sessions (27 to 137).
- Every ad segment went out blank (`blankInserted` 37 to 39 a midroll), and F-37 restarted the player at the release
  of each midroll (`blankRestart` at 22:36:37, 22:44:40 and 22:52:41 in the record-mode session).

`serviceWorker/test/integration/channel-br-midroll.int.spec.ts` (TS-864) gives the worker this midroll with every
backup type answering ads, poll by poll; it passes on 2.8.1 and on main.

### Level 2: the midroll in `sim/` (2026-12-09)

`sim/` reproduces B-069 with two break options, `grow` and `holdMs`, and B-062 with `sharedBreaks` (every token gets
the break at the same segments, so no backup lists a live segment the page's ads cover). Brave 158, headless, the
isolated page with the IVS SDK, the bundles of 2.8.1 and of main (`PURPLE_BUNDLE`), product defaults; reports in
`~/purple-recordings/2026-12-09-t864-l2/`.

```
PURPLE_BROWSER=/opt/brave-bin/brave PURPLE_BUNDLE=<bundle.js> python e2e/run.py L2-22|L2-23 --report <file>
```

| Run | Polls of the page's playlist | Longest gap | Video | Backup tokens asked |
| --- | --- | --- | --- | --- |
| L2-23, 2.8.1 | 147 in the break | 2.0 s | still 229 s (pod and hold), played 3 s after the release | 360 |
| L2-23, main | 148 in the break | 2.0 s | still 229 s, played 3 s after the release | 451 |
| L2-22 (240 s, no hold), 2.8.1 | 127 in the break | 2.0 s | still 241 s, played 3 s after the release | 378 |
| L2-22, main | 127 in the break | 2.0 s | still 241 s, played 3 s after the release | 451 |

- In every run the `<video>` stood paused at `readyState` 2 to 4 with 0.1 s buffered from the first ad segment to the
  release, then F-37's restart (`blankRestart` 85 and 120, one a run) and playing.
- With each backup token getting the break from its own first poll (the scenario's first version, `breaksSooner`),
  its live segments from before that poll replaced part of the page's ads (E5) and the video moved in stretches through
  the 240 s of L2-22 (`blankRestart` six times); `sharedBreaks` removes that.
- Backup tokens in L2-23: 360 (2.8.1) and 451 (main) in the run of 355 s, 227 s of it in the break, the only time
  with no clean backup: every type left out by F-10 for 5 s after its ads is asked again with a new token.

Level 2 runs Chromium only (the CDP `Fetch` bridge); the viewer's Firefox on macOS is not covered there.

## Reading

- The black or still picture through a break with no clean backup is F-14 as designed: the player gets the blank
  segment for each ad segment, so the picture stands (black at a load) until the ad and Twitch's held block are over
  (59 s at the preroll above, 3.5 minutes per midroll on this channel). The viewer's breaks had no clean type at all.
- In every run the break ended at the first playlist without ad segments and the player played again. The viewer's
  breaks of 8 to 16 minutes, spanning two of the channel's midrolls each with few new blank segments, were not
  reproduced at any level.
- Purple's worker ends the break at the first poll without ad segments or markers (level 1, the recorded playlists
  and TS-864), so the viewer's breaks need polls that did not reach it: the player not asking for its playlist. Break 1
  has no `firstCleanMs` and ends with `restart afterBlank count=49` 167 ms after the player's quality change; breaks 2
  and 3 start at an announcement (`firstCleanMs` 2) with 10 and 23 ad segments blanked where the replay counted 37 to 39 a
  midroll, and end 2 s before the next midroll's announcement, where the player asks for a new master on this channel.
  On Chromium the player asked every 2 s through the whole midroll (level 2); on Firefox 161 (Linux) through 70 s
  windows (the fake breaks above). A player that stops asking in a longer break on the viewer's Firefox (macOS) was
  not tested.
- On the viewer's machine another script wrapped the page's `Worker` after Purple. With Purple alone on Firefox 161
  the logs of 2026-11-27 had the `fetch` and `xhr` lines and not this one
  ([logged-in backups](2026-11-27-logged-in-backups.md#the-conflict-lines)). Whether that script changed what the
  player got is not known.

## Closed

On 2026-12-09 the maintainer closed T-864: the likely cause is another Twitch ad blocker running next to Purple on the
viewer's machine, the script that wrapped the page's `Worker` after Purple's bundle. The points below were not run.

## Open

- A midroll with no clean backup on `/channel-br` with 2.8.1, logged out (the viewer's state is not known): whether the
  player keeps asking for its playlist through the 3.5 minutes, on Firefox. The channel was offline from 22:55.
- Firefox through a break of blank segments as long as the channel's (fake breaks of 240 s, level 3): whether the
  player stops asking for its playlist.
- The backup tokens asked through a break with no clean backup (360 and 451 in L2-23): whether Twitch answers them
  all (T-866).
- Which script wrapped the viewer's `Worker` (the viewer's extension list, or twitch.tv itself as with XHR `open` in
  T-844).
