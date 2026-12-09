# The backups already found with ads, read again (F-59)

Date: 2026-12-08. F-59 (`recheckHeldBackups`, T-863) on the working tree after `38550a1`, headless and muted. It was on by
default for these runs. On 2026-12-09 the maintainer turned it off by default after the level 3 soaks, then on
again the same day, next to F-60.

## Level 2

L2-21 (`sim/` `l2-21-held-backup-ends-first`), Brave 156 on Linux, one run with F-59 on and one with
`L2_SETTINGS='{"recheckHeldBackups": false}'`. Every backup token is 8 segments into the midroll at its own first poll,
so a backup lists ad segments for its first 4 segments (8 s) and only live segments after them, while the page's break
goes on 8 segments more. Backup types `site` and `embed`; F-35 adds `site@android` and `picture-by-picture@android`;
`lowQualityFallback` off.

| | F-59 on | F-59 off |
| --- | --- | --- |
| checks | 7 of 7 | 7 of 7 |
| first clean backup after the first poll with ads | 10.0 s, `site` from the recheck (`heldBackupServed`) | 10.8 s, `site` through F-10's 5 s skip |
| recheck rounds | 6, 3 backups each (`site`, `embed`, `site@android`; the 360p `picture-by-picture@android` is left out) | none |
| token requests | 13 | 13 |
| blank segment URIs | 5 | 5 |
| longest run of seconds the video stood still | 11 | 12 |
| ad segments requested from `sim/` | 0 | 0 |

In this scenario the backup Purple first read with ads comes clean 8 s later. Without F-59, F-10 leaves its type out
for 5 s after each read with ads, and the read after that serves it. With F-59 the reads go on at every poll where no
type is clean, and the second read without ads serves it. The token requests stay the same: the types read with ads
inside the break still get a new token each (F-09, F-40).

```bash
PURPLE_BROWSER=/opt/brave-bin/brave python e2e/run.py L2-21 --report <file>
L2_SETTINGS='{"recheckHeldBackups": false}' PURPLE_BROWSER=/opt/brave-bin/brave python e2e/run.py L2-21 --report <file>
```

## Level 3

Two soaks at once, 2026-12-08 23:46 to 00:45, Brave 156, logged out, `debug` on, 60 minutes each: `f59-on` on
/channel-bl with the defaults, `f59-off` on /channel-bs with `recheckHeldBackups` off. Recordings in
`~/purple-recordings/2026-12-08-f59`.

| | `f59-on` | `f59-off` |
| --- | --- | --- |
| stitched midrolls | 8 (50 to 173 s) | 8 (50 to 144 s) |
| `twitch-maf-ad` slots | 9 | 11 |
| ad segments listed to the player / from the network | 194 / 0 | 279 / 0 |
| `heldRecheck` rounds / `heldBackupServed` | 146 / 0 | 0 / 0 |
| seconds the playhead stood still in the breaks | 100 (5 to 18 per break) | 120 (8 to 18 per break) |
| player restarts per break (F-28, F-37) | 1 or 2 | 1 |
| `earlyRelease` (F-38) | 8 | 8 |

Per midroll of `f59-on`: 8 to 47 recheck rounds of up to 3 held backups, none read twice in a row without ads before
F-38 released the page's playlist or a type in the chain came clean (`channel_home_live`, `dashboard`, `site`,
`embed`, `popout`, `site@android`; B-070). The backups held by F-59 are the first of each type found with ads in the
break: a token asked before it, whose ad runs with the page's, or one asked inside it, with an ad of its own (B-068).
The read texts were not kept, so when each held backup's own ad ended is not known. The seconds still came at the start of each
break, before a clean type was found, in both sessions; the two channels and their breaks differ, so the 20 s between
the totals do not measure F-59.

Unlike the logged-out midrolls of 2026-12-07 on Brave (5 and 6 restarts each, T-860), these had 1 or 2.

```bash
PURPLE_BROWSER=/opt/brave-bin/brave python e2e/soak.py f59-on --mode extension --debug --minutes 60 --slot 1 \
  --out ~/purple-recordings/2026-12-08-f59
PURPLE_BROWSER=/opt/brave-bin/brave python e2e/soak.py f59-off --mode extension --debug --minutes 60 --slot 2 \
  --setting 'recheckHeldBackups=false' --out ~/purple-recordings/2026-12-08-f59
python e2e/soak_report.py ~/purple-recordings/2026-12-08-f59 --json <file>
```
