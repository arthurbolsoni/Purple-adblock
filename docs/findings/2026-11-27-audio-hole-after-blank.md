# Holes in the player's buffer after blank segments (T-839, #114, #113)

Date: 2026-11-27. Firefox 161.0 (Linux), `/channel-ar` (TS, separate audio and video SourceBuffers). Purple 2.8.0 at
`bd33be1`, then with F-33. Probes: [`stills_probe.py`](probes/stills_probe.py),
[`av_buffer_probe.py`](probes/av_buffer_probe.py). Recordings in `~/purple-recordings/2026-11-27-t839/`.

## The report

Issue #114 (the reporter of #112 and #113), the Purple log of a stitched midroll on `/channel-av` with 2.8.0: each
backup type came clean, then had ads 1 to 6 s later; Purple went from type to type, the picture between 640x360 and
852x480; 2 segments blanked (F-14); at the end F-28 restarted the player (`segmentRepeat`, 3 segments), and 2 s later
the log read the audio's buffered end 5.93 s before the video's, with a 3 s still of the video.

## The run

`soak.py --browser firefox --mode extension --debug --all-playlists --minutes 12 --fake-breaks 90:60 --fake-sour 4`,
headless and muted: a fake break of 60 s every 90 s, and inside it each backup playlist comes clean for 4 s after its
first answer, then lists its last segment as an ad (`--fake-sour`, new in `e2e/worker-logger.js` for this task). Eight
fake breaks; Purple went from backup to backup (254 backups given) and, when every type had ads, merged (E5: 5
playlists, 13 to 15 segments replaced) and blanked the rest (5 times).

## What the buffers did with 2.8.0

At 17:45:20, after a merged playlist with ad segments answered blank, the audio SourceBuffer had a hole from 163.99 to
168.00 s and the video SourceBuffer none: a 3 KB video append took its range from 164.02 to 168.02 s. The media
element's buffered ranges (where both tracks have media) had the hole; the playhead stood at 164 s for 15 s. At 17:46:24
the audio had a hole from 48.04 to 50.05 s (one blank segment), the video covered it, and the playhead stood at 48 s
for 18 s while 16 s of media were buffered after the hole, until the Twitch player sought to 68.1 s by itself. Stills
of 2 s or more in 12 minutes: 4, 40 s in all (15, 2, 18 and 5 s).

The player appends in order: a hole behind media it has appended is never filled. On this channel the stills came
with the sound stopped too, since the playhead stopped.

## The avsync figure

After F-28's restart at 17:45:35 the timeline started over at 0, and 17 ms of video from the old one stayed at
[66.017, 66.034]. The log's `avsync` and `av_buffer_probe.py` took the end of the last range of each SourceBuffer, so
they read the audio 62.7 s behind the video, and the figure came down as the new appends reached 66 s; the ranges
under the playhead ended together. The 5.93 s of #114 two seconds after a restart is that reading. `avsync` now takes
the end of the range that holds the playhead (TS-839).

## F-33

`page/gap-jump.ts` (`jumpBufferGaps`, default on): a `<video>` that plays and stood still for 1 s, at the end of a
buffered range or in a hole, is moved to the next range's start + 0.05 s when that range starts within 180 s and holds
0.5 s or more. The same run with F-33's build, 18:01 to 18:13: stills of 2 s or more 2, 6 s in all (2 s, and 4 s that
began with nothing buffered); the playhead moved over holes at 18:05:00 (20 to 22.4 s) and 18:06:29 (106 to 112.1 s).
The audio's and the video's buffered ends 0.04 s apart at the end of the 2.8.0 run, 0.01 s with F-33.

| | 2.8.0 | F-33 |
| --- | --- | --- |
| stills of 2 s or more | 4 (40 s) | 2 (6 s) |
| merged playlists, blanked ones | 5, 5 | 5, 9 |
| restarts by Purple (F-24, F-28) | 1 | 3 |

With F-33 the restarts came after merged playlists (18:03:26 and 18:03:37, F-24) and at the end of a fake break (18:04:37, F-28), none within 20 s of a move over a hole.

## The two tracks apart after a break (F-37)

`soak.py --fake-breaks 90:40 --fake-backup-ads` (every backup all ads for 40 s every 90 s, so every ad segment reaches
the player blank), 20 minutes with F-33 to F-36. After the first break the player appended the next audio where the
audio had stopped (32.19 s, then on) and the next video 40 s further (72.04 s, the hole of the break): the media
element's buffered ranges, where both tracks have media, ended at 32.04 s, and the playhead stood there with 32 s of
media in the SourceBuffers. Nothing was past the playhead in both tracks, so F-33 had no range to move to and F-36 saw
no media ahead. It stood 3 minutes, to an F-24 restart, and after the third break for the last 12 minutes of the run.
In the run of the section above both tracks had the hole. When the audio reaches the video's range the sound is 40 s
of stream behind the picture: the tracks apart of #112 and #114.

F-37 (`restartAfterBlank`, default on): after the player fetched blank segments, the first playlist given without them
restarts the player (E6's pause and play; not when F-24 or F-28 restart it at that poll), so both tracks start over
together. Brave's scriptlet reloads the player after it gave blank segments. Two sessions at once, 15 minutes, 10
breaks each:

| | back to playing after the break (median, largest) | restarts | buffered ends apart at the end |
| --- | --- | --- | --- |
| F-37 | 2.1 s, 4.2 s | 10 (`afterBlank`, one a break) | 0.00 s |
| `restartAfterBlank` off | 4.0 s, 8.2 s | 1 (`stuck`, F-36) | 0.00 s |

The run without it did not come to the tracks apart this time (2 of 13 breaks in the run before).

A 40 minute session with F-37 after that: 26 breaks, the player back to playing 1.1 s after each (median; 4.4 s the
largest), 24 `afterBlank` restarts and 2 by F-24, no break left with the tracks apart.

## Results

- An ad segment answered with the blank segment leaves a hole in the player's buffer. On Firefox with a TS channel the
  next segment's video covered it and its audio did not; the playhead stood at the hole until the Twitch player sought
  ahead on its own, 15 to 18 s later. That is the picture and sound standing still during and after breaks with no
  clean backup in #113 and #114.
- The 5.93 s of #114's `avsync` line was the end of a few ms of video left from before the restart.
- F-33 moves over such holes after 1 s; in the same fake breaks the stills went from 40 s to 6 s.

- A break of blank segments can leave the audio where it was and the video a break further, with no moment in common:
  F-37 restarts the player at the first playlist without them.

## Open

- The reporter's log with F-33's build: `gapJump` lines and stills at breaks.
- Chromium with the same run (Brave), and an fMP4 channel (one SourceBuffer for both tracks).
- Whether the video freezing with the sound going on (#112's reports) is a hole in the video track alone: the media
  element plays the audio through it, so F-33 does not see a still.
