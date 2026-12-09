# Backup tokens and sessions across a page reload at a break

Date: 2026-12-08, 22:18 to 22:39 (UTC-3). Firefox 161.0 (Linux), record mode (no Purple), logged in (a copy of the
logged-in test profile) and logged out (a new temporary profile). Probe:
[`reload_tokens_probe.py`](probes/reload_tokens_probe.py).

```
PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u docs/findings/probes/reload_tokens_probe.py run /channel-br --profile login-copy --directory 7
PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u docs/findings/probes/reload_tokens_probe.py run --profile temp --directory 8
python docs/findings/probes/reload_tokens_probe.py summary ~/purple-recordings/2026-12-08-t863/reload-*.jsonl
```

Recordings in `~/purple-recordings/2026-12-08-t863/`.

## Origin

A viewer's diagnostic log (Purple 2.8.1 from Firefox Add-ons, Firefox 161 on macOS, settings at their defaults,
`/channel-br`, 2026-12-08 17:56 to 18:46 UTC-5): at the first load a preroll was served by `picture-by-picture` at
360p, clean from its first answer (582 ms). At the next three loads, 34 and 25 s apart (the viewer's reloads), every
type of the chain listed ad segments: at the second load `picture-by-picture` was clean at its first answer and had
ads 2.5 s later, at the third every type had ads at its first answer (0.8 s), at the fourth the page itself was in a
midroll. The maintainer asked whether this is the server's doing, and to measure it with the tokens kept across the
reload as well as discarded.

## Method

One cycle per channel, 25 s between steps, as the viewer's reloads:

| Step | What |
| --- | --- |
| `L1` | first load: as soon as the page's GQL headers are seen, one token per combination |
| `P` | 25 s later, the same page: new tokens (the control without a reload) |
| `R1` | the page reloaded (a new navigation to the channel): new tokens; the `L1` tokens asked for a new master (`L1m@R1`) |
| `R2` | reloaded again: the same |

Every playlist of the cycle is read every 4 s to the end of the cycle, the earlier ones across the reloads (the old
sessions kept). 19 combinations logged in, 17 logged out: Purple 2.8.1's chain (`site@android`, `site`, `popout`,
`frontpage`, `mobile_web`, `embed`, `picture-by-picture`, `picture-by-picture@android`, `autoplay`) and the types the
main branch adds (`channel_home_live`, `dashboard`, `site@ios`, `site@ps4`), with the page's GQL headers; `autoplay`
and `picture-by-picture` without `Authorization` (logged in only); `site`, `picture-by-picture`, `autoplay` and
`channel_home_live` without `Authorization`, `Client-Integrity` and `Client-Session-Id` and with a random
`X-Device-Id` (the reference script's opt-in signed-out backup tokens). Each round also reads the page's own media
playlist from inside its workers: a load counts as in a break when that playlist listed ad segments in 2 rounds or
more.

Two copies of each run went at once, about 2 minutes apart, by mistake (the first launch was taken for dead): 16
cycles per profile, each channel twice. Logged out the two copies were two viewers (two temporary profiles), logged in
the same account. 8 channels logged in (`/channel-br` among them), 8 logged out.

## Results

### The page's own playlist at each load

- Logged out, the page was in a break at 17 of the 32 reloads (`PREROLL` or `MIDROLL` in the new session's first
  playlists, B-045; some of them inside a midroll the channel was already running) and at 9 of the 16 first loads. On
  `/channel-bl`, in both copies, the first load had a preroll, the first reload none and the second reload one again.
- Logged in, the page was in a break at 7 of 48 loads: a preroll on one channel at every load of both copies and a
  midroll on a rerun channel at one first load. `/channel-br` gave no preroll at any of its 6 loads.

### New tokens while the page is in a break

| | Logged out | Logged in |
| --- | --- | --- |
| Combinations clean at every read, new tokens at a load in a break (`L1`, `R1`, `R2`) | 0 of 442 | 23 of 133 |
| The same, new tokens on the same page in a break (`P`) | 0 of 153 | 6 of 57 |
| The same, the `L1` tokens asked for a new master at a reload in a break | 0 of 289 | 12 of 76 |
| Combinations clean at every read, new tokens at a load with no break | 299 of 374 | 711 of 779 |

- Logged out, at the 27 moments when the page was in a break, no combination asked then was clean, whatever the type,
  platform or headers: a token asked then is a new session that gets its own ad at once (B-065 measured it logged in at
  midrolls). Asking new tokens on the same page (`P`) or after a reload gives the same.
- Logged in, at those moments `picture-by-picture` (`web` and `android`, the page's headers) was clean at every one
  (prerolls and the midroll, `L1`, `P`, `R1`, `R2`), and `autoplay` without `Authorization` (both header sets) at the
  first load and the first reload of the preroll channel, not on the same page (`P`) and not at the second reload. Every other combination had ads.
- A kept token asked for a new master behaves as a new token: same counts, same combinations.

### Sessions kept across the reload

A kept session is the media playlist of an earlier step read on after the reload, with no new token or master.

| Kept session, by its state at its last read before the reload | Clean at every read after the reload, page in a break | Page with no break |
| --- | --- | --- |
| Logged in, clean before | 62 of 62 | 1,224 of 1,224 |
| Logged in, ads before | 0 of 128 | 0 of 106 |
| Logged out, clean before | 269 of 320 | 442 of 442 |
| Logged out, ads before | 0 of 428 | 1 of 170 |

- A session that was clean before the reload stayed clean through the break the reload started on the page. The 51
  logged-out ones that did not were every kept session of one cycle, whose page had no break at `L1` and `R1` and the
  channel's own midroll at `R2`: they listed ad segments from their third or fourth read after the reload, as a stitched
  midroll reaches every token of the channel (B-062).
- A session with ads before the reload kept them: its own ad goes on whatever the page does.

## Reading of the viewer's log

- The viewer's first load fits the logged-in measurements: `picture-by-picture` clean at a preroll.
- At the second load `picture-by-picture` was clean at its first answer and had ads 2.5 s later, as B-062 has for
  tokens asked inside a break; at the third every type had ads at once; the fourth load was inside the channel's own
  midroll, where a stitched midroll reaches every token of the channel (B-062). The reload itself does not change the
  tokens: it starts a page session that often has its own break (B-045), and Purple, whose worker is new, asks every
  token again at that moment. Tokens asked then come with ads (0 of 442 logged out here).
- Purple 2.8.1 keeps nothing across a reload. Keeping the tokens would not help: a kept token asked for a new master
  is a new session. Keeping the clean backup sessions (their media playlist URLs) would: 62 of 62 logged in and 269 of
  320 logged out stayed clean through the page's new break.

## Open

- How long a kept session's playlist URL keeps answering after the reload (read here for 50 s at most); B-065 has
  `autoplay` tokens asked up to 67 minutes before still answering.
- `picture-by-picture` logged in was clean at every break here, and had ads in the viewer's later loads and at 10 of
  11 breaks on 2026-12-06 (B-065): it changes within hours.
