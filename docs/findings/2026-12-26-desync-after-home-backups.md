# Audio desync reported on 2.10.0 after breaks served by the home types (T-876, T-877, #114)

Date: 2026-12-26. Source: a second viewer's comment on #114 (2026-12-24, "2.10.0 Firefox still has a audio desync
issue") and its Purple log of `/channel-cu`: Purple 2.10.0 from Firefox Add-ons, Firefox 162.0 on Windows, settings at
their defaults, H.264 and AAC, 1080p60, 104 seconds. Read against the code of 2.10.0; no browser run.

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

## Results

- The cause of the desync is not found. #114's earlier cause (blank segments leaving a hole, T-839) does not fit: no
  still, no hole moved over, and no `afterBlank` restart.
- What the two breaks share: a home type to the end, then F-38's release with F-28's restart one segment back.
  T-860 already has these types behind the page's playlist, with 5 and 6 restarts per logged-out midroll.

## Open

- Whether the sound and the picture part inside the break, at the change to the home type, or after F-28's restart on
  the released playlist, which then lists about two live segments (T-876).
- Whether the -0.58 s was an append half done at 2 s or stayed until the next load.
