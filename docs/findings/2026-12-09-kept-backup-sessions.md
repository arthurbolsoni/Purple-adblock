# Backup sessions kept across a page reload: lifetime, level 2 and level 3 (F-60)

Date: 2026-12-09, 00:52 to 02:28 (UTC-3). Firefox 161.0 (Linux) through WebDriver BiDi, headless and muted; Brave 158
for level 2. Probes: [`session_lifetime_probe.py`](probes/session_lifetime_probe.py) (record mode, no Purple),
[`reload_kept_probe.py`](probes/reload_kept_probe.py) (the extension build, `debug` on).

```
PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u docs/findings/probes/session_lifetime_probe.py run --profile temp --minutes 95
PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u docs/findings/probes/session_lifetime_probe.py run --profile login-copy --minutes 95
python docs/findings/probes/session_lifetime_probe.py summary ~/purple-recordings/2026-12-09-t865/lifetime-*.jsonl
PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u docs/findings/probes/reload_kept_probe.py run --keep on --directory 8 --build <build> --tag=-v3
PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u docs/findings/probes/reload_kept_probe.py run --keep off --directory 8 --build <build> --tag=-v3
python docs/findings/probes/reload_kept_probe.py summary ~/purple-recordings/2026-12-09-t865/reload-kept-*.jsonl
PURPLE_BROWSER=/opt/brave-bin/brave python e2e/run.py L2-24
```

Recordings in `~/purple-recordings/2026-12-09-t865/`.

## Origin

T-865. On 2026-12-08 a token asked while the page is in a break had its own ad (logged out 0 of 442 clean), and a
backup session's media playlist URL that was clean before a reload stayed clean through it (B-068,
[sessions across a reload](2026-12-08-backup-sessions-across-reload.md)). The maintainer decided on 2026-12-09 to keep
the clean backup sessions across a reload (F-60, `keepBackupSessions`, default on), and asked how long a kept URL keeps
answering.

## Session lifetime

Per profile, one channel (logged out `/channel-bl`, a new temporary profile; logged in `/channel-bd`, a copy of the
logged-in test profile, deleted after the run), the page open on the channel. Four combinations, each a new token and
master with the page's headers: `site`, `picture-by-picture` and `embed` on `web`, `autoplay` on `android`. Per
combination one "steady" session read every 20 s for 95 minutes, and one "idle" session per gap of 0.5, 1, 2, 5, 10,
20, 40, 60 and 90 minutes, read at its start, after the gap, and 20 s later.

### URLs

| Profile | Steady reads | Idle reads after the gap | First failure |
| --- | --- | --- | --- |
| logged out | 1136, all 200 | 36, all 200 (up to 90 minutes) | none |
| logged in | 1136; 200 until 88 minutes | 32 of 32 at 0.5 to 60 minutes 200; 4 of 4 at 90 minutes 404 | at 88 minutes on every session at once: two reads with `ENDLIST`, then 404 (the channel's stream ended; the page moved to `/channel-bh`) |

### A session's own preroll

Logged out, the `embed` and `picture-by-picture` sessions began with ad segments numbered from 0 (no live segment) at
their first read; `site` and `autoplay` began live. On the steady `embed` session (first read at 4 s): 4 ad segments,
then at 24 s 8 ad segments and 4 live, at 44 s 8 and 14, at 65 s live only. The idle sessions, first read again after
their gap:

| Session | First read | Read again | Next read |
| --- | --- | --- | --- |
| idle 0.5 `embed` | 3 s, ads | 34 s, 8 ads and 9 live | 54 s, live only |
| idle 0.5 `picture-by-picture` | 14 s, ads | 34 s, 8 ads and 4 live | 54 s, 8 ads and 14 live |
| idle 1 `embed`, `picture-by-picture` | 3 s and 13 s, ads | 64 s, live only | 84 s, live only |
| idle 2 `embed`, `picture-by-picture` | 3 s and 13 s, ads | 124 s, live only | 144 s, live only |

Logged in no session began with ad segments. Midrolls reached every session at the same moment in both profiles (B-062):
the steady sessions' ad segments came at the same reads as the page's.

### A session left unread

A session read again after its gap, against the steady sessions read at the same moment (live, but for logged in at
40 minutes):

| Gap (minutes) | Logged out | Logged in |
| --- | --- | --- |
| 0.5, 1, 2, 5, 10 | 0 of 20 began with ads numbered from 0 | 0 of 20 |
| 20 | 4 of 4 | 0 of 4 |
| 40 | 2 of 4 (`embed`, `picture-by-picture`; `site` and `autoplay` live, numbered on) | 4 of 4 (during the channel's midroll; the steady sessions listed the midroll numbered on, the idle ones ads numbered from 0) |
| 60 | 4 of 4 | 0 of 4 |
| 90 | 4 of 4 | (404, the stream ended) |

Each of these began with 3 or 4 ad segments numbered from 0 and no live segment, and listed 8 to 15 ad segments 20 s
later, as a session's own preroll at its first read.

## Level 2

L2-24 (`sim/` `l2-24-reload-in-break`): a midroll on the shared timeline (`sharedBreaks`) 24 s after the page's first
poll, 60 s long; the page's type gets it, the other types only when their token is asked inside it (`tokensInBreak`,
B-068). The page loads again 30 s after its first load, inside the break, in the same tab: the isolated page runs Purple
as the userscript does, so the sessions go through the tab's `sessionStorage`. Brave 158, with build 3 below; the run
with build 1 gave the same outcome:

| Run | Second page |
| --- | --- |
| `keepBackupSessions` off | 109 token requests after the reload, the page's included; 110 sessions created, every one inside the break; 30 blank segments listed |
| defaults | 11 kept sessions adopted; `site` and `site@android` read with ads (`site` is the page's type, which gets the break), the other 9 clean; `channel_home_live` served the break; one token request after the reload (the page's); no blank segment, no ad segment requested |

## Level 3

`reload_kept_probe.py`: Firefox 161, logged out, a new temporary profile per arm, both arms at the same time on the same
8 channels (the first 8 of the directory). Per channel the page is loaded (L1), then loaded again five times (R1 to R5)
in the same tab, 25 s apart, as the viewer's reloads in T-864. Each cell: the page in a break at the load (· none),
**S** a backup served from the first poll with ads, s a backup served later, and the blank segments listed.

Three builds:

1. F-60 keeping per type the session read without ads last, else one never read whose token came outside the page's
   breaks.
2. Per type the session read without ads last, else the oldest (read with ads, or never read): the rule kept.
3. Build 2 with the two changes of "A late store" below.

Every build ran with F-59 on, its default.

| Run | Arm | Reloads in a break | Served from the first poll with ads | Blank segments |
| --- | --- | --- | --- | --- |
| 1 (01:15 to 01:36) | on | 28 | 3 | 334 |
| 1 | off | 28 | 0 | 363 |
| 2 (01:40 to 02:02) | on | 30 | 27 | 46 |
| 2 | off | 30 | 0 | 402 |
| 3 (02:05 to 02:27) | on | 28 | 19 | 173 |
| 3 | off | 28 | 0 | 393 |

### Run 1

| Channel | Arm | L1 | R1 | R2 | R3 | R4 | R5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/channel-am` | on | 8 | 16 | 16 | 11 | 11 | 11 |
| `/channel-am` | off | 11 | 11 | 11 | 11 | 11 | 11 |
| `/channel-be` | on | 11 | 11 | 11 | 11 | 16 | 11 |
| `/channel-be` | off | 16 | 11 | 16 | 11 | 11 | 11 |
| `/channel-bl` | on | · | · | 11 | **S** 0 | **S** 0 | **S** 0 |
| `/channel-bl` | off | · | · | 16 | 11 | 16 | 11 |
| `/channel-bm` | on | 11 | 11 | 11 | 11 | 11 | 11 |
| `/channel-bm` | off | 11 | 11 | 11 | 11 | 11 | 11 |
| `/channel-bt` | on | 16 | 16 | 11 | 11 | s 11 | · |
| `/channel-bt` | off | s 11 | 11 | 11 | 11 | s 9 | · |
| `/channel-bu` | both | · | · | · | · | · | · |
| `/channel-bv` | on | 13 | 19 | 20 | 19 | 16 | 20 |
| `/channel-bv` | off | 14 | 19 | 20 | 19 | 20 | 19 |
| `/channel-bw` | both | · | · | · | · | · | · |

At the channels with a preroll at every load nothing was kept: every backup token was asked inside the page's preroll
and listed ads, and the reload came before any was read without ads. At `/channel-bl` the sessions kept from L1 (never
read, asked at a load with no break) all listed ads at R2, the same as every new token of the other arm; the worker's
report of R2 had no session and was not sent (an empty list on a worker that had told nothing), so the page kept the
same 11 sessions, and at R3 the same `site` session listed ads at its first read and none from the next poll on, and
served R3 to R5 while the other arm's new tokens listed ads. This is the case that led to rule 2.

### Run 2

| Channel | Arm | L1 | R1 | R2 | R3 | R4 | R5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/channel-am` | on | · | 11 | **S** 0 | **S** 0 | **S** 0 | **S** 0 |
| `/channel-am` | off | · | 16 | 11 | 11 | 11 | 16 |
| `/channel-be` | on | 11 | **S** 0 | **S** 0 | **S** 0 | **S** 0 | **S** 0 |
| `/channel-be` | off | 11 | 11 | 11 | 11 | 11 | 11 |
| `/channel-bl` | on | 11 | **S** 0 | **S** 0 | **S** 0 | **S** 0 | **S** 0 |
| `/channel-bl` | off | 16 | 16 | 11 | 11 | 11 | 11 |
| `/channel-bt` | on | 11 | **S** 0 | **S** 0 | **S** 0 | **S** 0 | 11 |
| `/channel-bt` | off | 11 | 11 | 11 | 11 | 11 | 11 |
| `/channel-bu` | both | · | · | · | · | · | · |
| `/channel-bv` | on | 17 | s 12 | **S** 0 | **S** 0 | **S** 0 | **S** 0 |
| `/channel-bv` | off | 15 | s 30 | 19 | 15 | 20 | 15 |
| `/channel-bw` | both | · | · | · | · | · | · |
| `/channel-c` | on | 11 | **S** 0 | **S** 0 | **S** 12 | **S** 0 | **S** 0 |
| `/channel-c` | off | 11 | 11 | 19 | 11 | 11 | 16 |

### Run 3

| Channel | Arm | L1 | R1 | R2 | R3 | R4 | R5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/channel-am` | on | 11 | **S** 0 | **S** 0 | **S** 0 | **S** 0 | **S** 0 |
| `/channel-am` | off | 11 | 11 | 11 | 16 | 11 | 11 |
| `/channel-be` | on | 11 | **S** 0 | **S** 0 | **S** 0 | **S** 0 | **S** 0 |
| `/channel-be` | off | 11 | 11 | 11 | 11 | 11 | 16 |
| `/channel-bl` | on | 16 | s 7 | **S** 0 | **S** 25 | 19 | 19 |
| `/channel-bl` | off | 19 | 18 | s 11 | 16 | 20 | 15 |
| `/channel-bt` | on | 11 | **S** 0 | **S** 0 | **S** 0 | **S** 0 | **S** 0 |
| `/channel-bt` | off | s 11 | 11 | 11 | 11 | 11 | 16 |
| `/channel-bu` | both | · | · | · | · | · | · |
| `/channel-bv` | on | 12 | 17 | 16 | 20 | 20 | 19 |
| `/channel-bv` | off | 19 | 16 | 20 | 19 | 20 | 20 |
| `/channel-bw` | both | · | · | · | · | · | · |
| `/channel-c` | on | · | · | 11 | **S** 0 | **S** 0 | · |
| `/channel-c` | off | · | · | 11 | 16 | 11 | · |

At `/channel-bl` R3 a kept session served from the first poll and then every session, kept or new, listed ads (25
blank segments in R3, all of R4 and R5 in both arms); at `/channel-bv` every session listed ads at every load of both
arms, 16 to 20 blank segments a load against 11 at the prerolls of the other channels: ads on every session at once,
as at a midroll (B-062).

### A late store

At run 2's `/channel-bt` R5 the content script's stored sessions reached the worker 60 ms after the channel's usher
request: F-22 had asked a token for each of the 11 types, and each master that came after the adoption replaced the
type's servers, the kept session among them, so no kept session was read. Two changes (build 3): a kept session not
read yet is not replaced by a new master of its type (`Server.keptUnread`), and the content script reads the stored
sessions next to the settings instead of after them. In run 3 one load had the store after F-22's tokens
(`/channel-bu` R2, no break).

## Reading

- Every backup session's media playlist URL answered for 95 minutes logged out and until the stream ended logged in:
  10 minutes (`KEPT_MAX_AGE_MS`) is bounded by the preroll a session begins when left unread for 20 minutes or more,
  not by the URL.
- Logged out a new backup session has its own preroll and a reloaded page in a break gets a new one for every token it
  asks; a session from an earlier page has its preroll behind it. With rule 2 the reloads in a break were served from
  their first poll with ads in 27 of 30 and 19 of 28 (the arm without F-60: 0 of 30 and 0 of 28); at the others every
  session, kept or new, listed ads, but for one load of run 2 (the late store).

## Open

- Level 3 logged out and on Firefox only. Logged in, only `picture-by-picture` was clean when asked inside a break
  (B-068); the Chromium extension stores the sessions through the same content script.
- T-867: backup masters stored for 20 minutes or more unread, at a midroll.
