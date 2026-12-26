# Audio desync reported on 2.10.0 after breaks served by the home types (T-876, T-877, #114)

Date: 2026-12-26. Source: a second viewer's comment on #114 (2026-12-24, "2.10.0 Firefox still has a audio desync
issue") and its Purple log of `/channel-cu`: Purple 2.10.0 from Firefox Add-ons, Firefox 162.0 on Windows, settings at
their defaults, H.264 and AAC, 1080p60, 104 seconds. Read against the code of 2.10.0, then run on Firefox 162.

## The log

| | First break | Second break |
| --- | --- | --- |
| Start | 12:09:52.1, 7 s after the load | 12:10:33.1, 4 s after the load |
| Kind, declared | stitched midroll, 15 s | stitched midroll, 30 s |
| `site` | clean at 1.0 s, ads at 4.3 s | ads at 2.2 s |
| Other types written | none | `popout`, `frontpage`, `mobile_web`, `embed`, `site@android` ads, `picture-by-picture` clean, at 2.2 s |
| Picture | 1080p | 640x360 from 3.1 s, 1920x1080 from 11.1 s |
| End | 18.3 s, `quality=1080p60`, no `backup` | 35.4 s, `quality=1080p60`, no `backup` |
| Blanked | 2 | 2 |
| Restart | `segmentRepeat`, 1 (F-28) | `segmentRepeat`, 1 (F-28) |
| `avsync` 2 s after the start | -0.01 s | 0.04 s |
| `avsync` 2 s after the restart | 0.04 s | -0.58 s (the audio's end before the video's) |
| Next `load` | 18.6 s after the end | 19.5 s after the end |

No `stall`, `gapJump`, `playerError` or `conflict` line.

## What the log does not say, and what follows from the code

- `BACKUPS` in `page/diagnostics.ts` did not have F-43's `channel_home_live` and `dashboard` nor F-41's
  `autoplay~anon`: their `backupTry` lines were dropped, and `backup` was dropped from `breakEnd` and `request`. The
  live archive's events (F-62) had no line at all. Fixed in T-877.
- **A home type served both breaks to their end.** In the first one no type after `site` has a line, and the home types
  are the ones asked right after it; a clean one ends the poll's search. In the second the 1080p picture came back with
  no `clean` line of a type the log knows.
- The archive did not serve them: its restart is E6's pause and play, which writes an `avsync moment=restart` 2 s later,
  and each one in the log goes with a `segmentRepeat`.
- Both breaks ended at F-38's release: the declared length and about two live segments (3.3 and 5.4 s).
- The later loads are not Purple's: F-15's reload is off by default, F-54's comes inside a break, and F-45's writes
  `restart why=wedgeReload`. They have no `quality` line, which a new page writes at its first quality event, so they
  look like the player built again in the same page, by the viewer or by Twitch's player. The log cannot tell which.
- `avsync` did not measure the part of the breaks the home types served: its one reading inside a break is 2 s after the
  start, before the change of source in both. A reading over 0.5 s is taken again only 5 min later, so whether the
  -0.58 s stayed is not known.

## The stream itself

The channel's public recording of that broadcast covers the log's minutes. Its 13 segments of 10 s from 20:09:40 to
20:11:45 UTC, at the source quality and at 360p (`picture-by-picture`'s), read packet by packet: the audio and the video of
every segment start and end within 0.032 s of each other, with no gap or step in either. While a segment downloads, the audio
that has arrived ends at most 0.104 s before the video that has (0.021 s at 360p). So neither the stream nor a half-done
append of it gives the log's -0.58 s.

## The backup types

`av_content_probe.py types` on 4 TS channels, 7 types read at the same moments (`site`, `popout`, `channel_home_live`,
`dashboard`, `embed`, `frontpage`, `site@android`): the same live numbers, date-times and newest segment at all 4 polls,
and the segment of one live number byte for byte the same file from every type (8 live numbers, 54 downloads; B-078). A
home type gives the player the same media as any other.

## Runs on Firefox 162

[`av_content_probe.py`](probes/av_content_probe.py), Firefox 162.0 on Linux, headless, logged out, TS channels, the Twitch
player build of the log (`b9dd13014638`), Purple at `dd5dbe0`. The probe reads the media, not the buffers' ends: the PTS of
every picture and audio frame in the TS segments the player fetched, the place of the same frames on the media timeline
(every append, matched by content: 98 % of them), and the frame the `<video>` shows (`requestVideoFrameCallback`). The gap
is the PTS of the picture shown minus the PTS of the sound at `currentTime`.

- `home`, `other`: stitched midrolls written into the page's own playlists in Twitch's shape (announced, ad segments with one
  more number than the live ones they cover, the live marker, the block held), and the backups clean or with ads in the
  order of the log's two breaks. The type that serves to the end: a home type, or `popout` with `homeBackups` off.
- `real`: Twitch's own breaks at the load (`embedPageToken` off so they come), 15 loads, 9 stitched breaks, two of them
  midrolls served in turn by `site`, `channel_home_live`, `frontpage` and the live archive.

| Arm | Restarts | Measured | Gap after them (median of each) | Playing again after |
| --- | --- | --- | --- | --- |
| `home` | 29 | 26 | -0.038 to +0.018 s | 0.42 s |
| `other` | 21 | 14 | -0.028 to +0.019 s | 0.79 s |
| `real` | 10 | 10 | +0.001 to +0.018 s | 0.64 s |

By kind: F-28's `segmentRepeat` 31 (playing again after 0.84 s, median; 1.53 s at most), the archive's 18, F-24's 9, F-37's 2.
A restart is measured from 1.5 to 20 s after it; the 10 not measured had another within 3 s. Through whole sessions, breaks
included, the two tracks held the same moment of the stream within 0.055 s of each other on the media timeline at all 4,297
readings; the 76 readings with a gap over 0.1 s were all the frame shown ahead of or behind `currentTime`, most of them at a
load. Five more sessions of 25 minutes, on other channels, had no stitched break: within 0.055 s too, at 14,205 readings.

Tried on the way, none with the tracks apart:

- Every restart emptied both SourceBuffers and started the timeline over.
- Segments cut short on purpose (10, 30, 50, 70 and 85 % of the bytes missing): both tracks have the same hole.
- Firefox's own log of its audio output (`AudioSink`, `AudioSinkWrapper`) at 3 restarts with the page's sound on: the audio
  written is 0.13 to 0.20 s ahead of the clock (medians over 5 s), before and after.
- The log's `avsync` figure, taken every 0.1 s from the recorded buffers: within 0.1 s at 97.7 % of 22,824 instants, below
  -0.5 s at 0.04 %. 2 s after a restart, when the log reads it, within 0.06 s at 59 of 59. The viewer's -0.58 s is not what
  these restarts give. One of -0.68 s came with the tracks in step, while the player moved over a 4 s hole, so one reading
  alone does not tell.

## Firefox and Chromium side by side

The maintainer's lead: on Firefox, and never on Chromium, the sound came apart from the picture when a `.ts` of another flow
of the same stream (another session's playlist, or another quality) came in after the stitching.
[`av_heard_probe.py`](probes/av_heard_probe.py) records what the browser plays, on a sound server of its own, finds each
moment of it in the channel's `audio_only` flow (median fit 0.99) and compares it with the picture shown at that moment. The same
channel and the same written breaks at once in Firefox 162 and Brave 158, Purple at `bed6ce6`; each break goes page,
`site`, `picture-by-picture` (360p), a home type, page. At its end the page numbers the stream one further ahead, so the
player gets the live segment it is playing once more, under the next number. "No restarts": `restartOnRepeat`,
`restartOnSequenceBack`, `restartAfterBlank` and `archiveRestart` off.

| | Channel | Browser | Readings after the first midroll | Over 0.1 s apart | Picture against sound after the breaks |
| --- | --- | --- | --- | --- | --- |
| No restarts | 1 | Firefox | 233 | 44.6 % | -1.84 s, to the next ones |
| No restarts | 1, again | Firefox | 238 | 53.8 % | +0.15 s, then +0.11 to +0.30 s |
| No restarts | 1, again | Brave | 321 | 0.3 % | in step |
| No restarts | 2 | Firefox | 286 | 70.6 % | -1.82 s, then -3.79 s |
| No restarts | 2 | Brave | 344 | 0.0 % | in step |
| Purple's defaults | 1 | Firefox | 317 | 1.6 % | in step |
| Purple's defaults | 1 | Brave | 320 | 0.9 % | in step |
| The stitch marked, no restarts | 2 | Firefox | 259 | 0.8 % | in step |
| The stitch marked, no restarts | 2 | Brave | 262 | 1.1 % | in step |

- **Firefox only, as the maintainer said.** The player does the same in both: it puts the repeated segment where it already
  was, sound and picture, and declares every picture after it 2 s long (3,359 pictures on Firefox, 3,719 on Brave; none before
  it, none with the stitch marked or the player restarted). The video's buffered end goes 2 s past the audio's at each break
  (-2.05, -4.06, -6.05 s on Brave). Chromium shows each picture until the next one's time and goes on in step; Firefox's
  picture falls behind the sound and stays there.
- So T-825's reading on Brave, the picture behind the sound by the buffers' ends, was not what a viewer of Brave gets; and the
  log's `avsync` warns on Chromium where nothing is heard.
- `-0.58` s has the sign of this fault, at part of a segment. The viewer's restart was F-28's, which keeps Firefox in step
  in every run here: why that player had it after one is not known.
- "Marked": an `EXT-X-DISCONTINUITY` before the segments the player can take next when the numbers of the stream change, and no
  restart. Firefox stays in step. The video does not stop (0 s; 0.84 to 1.14 s with the pause and play) and nothing is skipped
  (2.2 s with it); the last 1.7 s are shown again. The same on Brave.
- A change of flow alone does nothing. In the three Firefox runs with no restart and no mark the flow given to the player
  changed 37 times: 28 kept the numbers (F-23, F-27) and 9, the page's return at each break's end, did not. The nine changes
  before the first of those returns left the picture within 0.06 s of the sound (median of each stretch). Most flows stayed
  4 to 11 s in these runs.
- The mark as written for these runs is not enough for that. It goes by the last playlist given and keeps one stitch at a
  time. With another flow at every poll ([`flow_change_mark_probe.ts`](probes/flow_change_mark_probe.ts), a simulation, no
  browser) nothing comes again while the flows share their numbers; with the page one ahead of three backups, 230 of 1,275
  segments that came again had no mark, and 590 of 1,607 with each flow on numbers of its own. By the last segment the player
  downloaded, which the worker's `fetch` hook sees, none: a mark before the next number when it is not the live segment after
  that one. The mark keeps the sound and the picture together; the segment is still shown again, or skipped.
- Not the cause either: the playlist reaching the player 250 ms after the pause and play; the page building its player again
  between two breaks (Purple's pause and play still reached it).

## Another flow at every playlist

The maintainer's question: in a break each `.ts` can come from another flow. `av_content_probe.py --turns` gives the player
another flow than its last segment's at every playlist of a written break, one of four at random (two sessions at the page's
quality, 480p, 360p): on the numbers Purple gives them (`aligned`), or each on numbers of its own, 0 to 3 further ahead
(`own`). `--mark download` marks by the last segment the player downloaded, `--mark playlist` as in the runs above. A break
every 34 s, 18 s of ads. "Out of step": readings over 0.1 s apart after the first break, by the media's timestamps. "No new
picture": the stretches over 1 s without one.

Purple's restarts off, the mark written by the probe:

| Numbers | Mark | Browser, channel | Segments from another flow | Again, passed | Without a mark | Out of step | No new picture |
| --- | --- | --- | --- | --- | --- | --- | --- |
| own | none | Firefox, 3 | 20 of 41 | 14, 10 | 24 | 47.7 %, to -5.7 s | 81 of 103 s |
| own | none | Firefox, 4 | 23 of 52 | 14, 12 | 26 | 9.3 % | 68 of 100 s |
| own | none | Brave, 3 | 24 of 52 | 18, 11 | 29 | 0.0 % | 37 of 96 s |
| own | playlist | Firefox, 4 | 24 of 46 | 14, 14 | 13 | 3.8 % | 16 of 99 s |
| own | download | Firefox, 3 | 21 of 45 | 15, 9 | 0 | 2.0 % | 0 of 106 s |
| own | download | Firefox, 4 | 26 of 49 | 16, 13 | 0 | 4.0 % | 4 of 105 s |
| own | download | Brave, 3 | 20 of 40 | 14, 9 | 0 | 0.3 % | 1 of 101 s |
| own | download | Brave, 4 | 22 of 47 | 14, 11 | 0 | 0.6 % | 3 of 98 s |
| aligned | download | Firefox, 4 | 40 of 41 | 3, 0 | 0 | 2.4 % | 5 of 103 s |
| aligned | download | Brave, 4 | 40 of 47 | 3, 0 | 0 | 0.0 % | 7 of 106 s |

Purple itself, every other setting at its default, the change of flow under it, in what it reads (`--under`; `own`: the
numbers move inside a break, which F-23's shift, kept for the break, does not follow):

| Numbers | `markStitches` | Browser, channel | Segments from another flow | Marks | Restarts | Out of step | No new picture | Behind live, before and after the breaks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| aligned | on | Firefox, 3 | 28 of 35 | 3 | 0 | 1.4 % | 1 of 97 s | 2.7, 4.0, 5.1 s |
| aligned | on | Brave, 3 | 30 of 37 | 3 | 0 | 0.0 % | 1 of 97 s | 3.0, 4.1, 6.2, 6.3 s |
| aligned | on | Firefox, 5 | 28 of 35 | 3 | 0 | 0.3 % | 3 of 100 s | 1.4, 4.6, 4.8, 5.8 s |
| aligned | on | Brave, 5 | 30 of 36 | 3 | 0 | 0.0 % | 2 of 97 s | 2.2, 5.1, 5.2, 6.3 s |
| aligned | off | Firefox, 3 | 30 of 36 | 0 | 3 | 2.4 % | 10 of 97 s | 6.6, 0.9, 1.6 s |
| aligned | off | Firefox, 5 | 30 of 36 | 0 | 3 | 0.8 % | 6 of 104 s | 2.8, 1.2, 1.3, 1.4 s |
| own | on | Firefox, 3 | 24 of 45 | 12 | 2 | 2.5 % | 2 of 102 s | 4.5, 3.8, 7.9, 10.6 s |
| own | on | Brave, 3 | 17 of 38 | 9 | 0 | 0.0 % | 3 of 98 s | 7.7, 10.5, 13.7, 12.8 s |
| own | off | Firefox, 3 | 18 of 39 | 0 | 14 | 13.3 %, to -1.8 s for 3.5 s | 29 of 104 s | 3.6, 0.9, 0.9, 2.5 s |

- A flow a segment changes nothing while the numbers agree, in both browsers: the one segment again is the page's return.
- With the mark before every segment that is not the next live one, both browsers stay in step however the flows number the
  stream. What Firefox still shows out of step comes at a stitch and is gone in 2 s at most.
- Without it, on flows with other numbers, Firefox's picture falls up to 5.7 s behind and then stops, once with the sound,
  to the end of the session (47 s). Brave stays in step and its picture stops too.
- **Today's restarts do not cover that case**: the first desync seen here with Purple's defaults. F-28 goes by the playlists
  given and restarts at 10 of them; segments the player got again between two (`took` 0 and -2 in the notes) went by, and
  the picture was 1.7 and 1.8 s behind for 3.5 s each time, until the next restart.
- The price of the mark is the delay: each segment again is 2 s further behind the live stream, where the restart goes back
  to 1 s from it. The player then plays at 1.03 on its own and takes back 1.3 to 1.7 s a minute, so the breaks 34 s apart
  here add up. The stop at a break's start adds 1 to 2 s too, with the restart as well, which then clears it. The same seconds are buffer: with the restart the video also stops at the start of the next breaks (1.7
  to 2.1 s), with the mark only at the first one, and at no `aligned` stitch.
- The sound of channel 4 repeats itself, so it could not be placed in the stream; on the others the sound recorded gives the
  same picture as the timestamps.

## Firefox and a pause and play

F-28 restarts the player with a pause and play at the end of each stitched midroll. Firefox bugs with the sound after one,
read on 2026-12-26:

| Bug | What | State |
| --- | --- | --- |
| [2095362](https://bugzilla.mozilla.org/show_bug.cgi?id=2095362) | twitch.tv: after a pause and play, old audio left in the one SourceBuffer of an fMP4 channel plays (T-829's cause, found there on its own) | open; F-29 keeps it from happening with Purple |
| [2059006](https://bugzilla.mozilla.org/show_bug.cgi?id=2059006) | the audio clock moves in steps after a pause and play (Linux) | open |
| [2083549](https://bugzilla.mozilla.org/show_bug.cgi?id=2083549) | an audio stream stopped by a pause used again: the clock ahead of the sound by 0.16 s, 1080p60 on twitch.tv | fixed in 160 |
| [2075947](https://bugzilla.mozilla.org/show_bug.cgi?id=2075947) | each change of playback rate leaves the sound further behind | fixed in 161 |
| [2096283](https://bugzilla.mozilla.org/show_bug.cgi?id=2096283) | Windows 11: the sound a constant 0.43 s behind the clock until a new audio output is made | open, cause not confirmed |

None of them is shown to be this report's.

## Results

- Reproduced on Firefox 162 and not on Brave 158, with Purple's restarts off: a live segment again from another flow of the
  stream, after the stitch, leaves the picture 1.8 s behind the sound at each break.
- With Purple's defaults it did not come in 60 restarts, with a home type or without: F-28's restart covers that segment.
- With another flow at every playlist and flows that number the stream differently inside the break, it came with Purple's
  defaults too: F-28 misses segments the player got again. An `EXT-X-DISCONTINUITY` placed by what the player downloaded
  keeps Firefox and Brave in step in all of them (F-65, `markStitches`, on by default, T-881).
- `homeBackups` makes no difference: the media is the same file.
- Not the stream: its own tracks are in step through the log's minutes.
- Two faults of Purple's found on the way, neither of them the report's: T-879, fixed the same day, and T-880.

## Open

- Firefox on Windows, the viewer's system, was not run: its audio output is another one (T-876).
- Whether the -0.58 s stayed. A log from a build with T-878 has `avsync moment=again` 10 s later, and `moment=backup` at
  each source.
- How the viewer's Firefox got such a segment with Purple's defaults: the log has one restart a break and no word on the
  numbers inside it. A build with T-881 writes `stitch again=N`.
- Whether flows number the stream differently inside a break on Twitch, past F-23's shift: a backup that got ads of its own
  after the shift was taken would (B-054). Not seen in these runs, where it was written.
