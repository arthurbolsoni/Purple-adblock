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

- The desync did not come in 60 restarts on Firefox 162 on Linux, with a home type or without. What Purple gives the
  player puts the sound and the picture of the same moment together.
- `homeBackups` makes no difference: the media is the same file.
- Not the stream: its own tracks are in step through the log's minutes.
- Two faults of Purple's found on the way, neither of them the report's: T-879 and T-880.

## Open

- Firefox on Windows, the viewer's system, was not run: its audio output is another one (T-876).
- Whether the -0.58 s stayed. A log from a build with T-878 has `avsync moment=again` 10 s later, and `moment=backup` at
  each source.
- A break that ends without a restart. The page's playlist could keep the player's numbers for the rest of the load
  (moving its `MEDIA-SEQUENCE` line) where F-28 pauses and plays: no 0.8 s stop at each midroll's end, and no pause and play
  for a browser to get wrong. It would edit playlists without ads (rule 3), so it is the maintainer's decision.
