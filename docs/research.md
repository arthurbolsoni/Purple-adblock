# Research: Brave's Twitch ad blocking

Snapshot taken on 2026-10-03.

## Sources used

Only what Brave ships today:

- `brave/adblock-resources`: its Twitch scriptlet in `resources/` (last synced on 2026-08-28), called "the reference script" in Purple's docs and code.
- `brave/adblock-lists`: `brave-lists/experimental.txt` and `brave-lists/brave-twitch.txt`.
- `ryanbr/TwitchAdSolutions`: upstream that Brave syncs the script from. Its changelog explains field behavior behind several defaults.
- `ryanbr/TwitchAdSolutions`: the reference script's testing variant. Changes land there first and move to the release script after some days of field logs (the changelog's "promoted from the testing scripts"). Its `[AD DEBUG]` console lines measure each break (the playhead still, freezes with the buffered ranges and frame counts, picture height, a frozen picture with the playhead moving, the ad block held after the stream is live again, which backup came clean on a new token); the level 3 soaks record the same (T-847, [tests](tests.md)). No code is taken from it.

`pixeltris/TwitchAdSolutions` is archived and is not used.

## Brave Shields

Shields runs `adblock-rust`, which reads uBlock Origin–style filters. Active Twitch rules, in the "Brave Experimental Adblock Rules" list (`brave-lists/experimental.txt`):

```
twitch.tv##+js(<the reference script>)
twitch.tv##+js(no-fetch-if, edge.ads.twitch.tv)
```

The "Brave Twitch Adblock Rules" list (`brave-lists/brave-twitch.txt`) has the same rules commented out. To turn it on: Shields set to Aggressive and both lists enabled.

`brave/adblock-resources` also ships `video-swap-new-ublock-origin.js`; neither of the two lists above references it.

## The reference script

### Injection

- Replaces `Worker` (as Purple does) and hooks the window `fetch`.
- Runs only in the top frame or in embed contexts (`player.twitch.tv`, `embed.twitch.tv`, `/embed/`).

### Headers and token

- Copies from the page GQL requests: `X-Device-Id` (or `Device-ID`), `Client-Integrity`, `Authorization`, `Client-Version`, `Client-Session-Id`.
- The backup token request is sent from the main window on behalf of the worker (comment in the code: "workers can't make credentialed requests").
- Persisted `PlaybackAccessToken` with hash `ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9`, `platform: "web"` (`"android"` for `autoplay`).
- Accepts two response shapes: `data.streamPlaybackAccessToken` and `streamPlaybackAccessToken` (seen for `embed`).

### The page's own request

- Changes the `playerType` of the page's `PlaybackAccessToken` to `popout` (single and batched bodies).
- Removes `parent_domains` from the usher URL (comment in the code: "stripping it gets rid of fake ads").
- Empties the body of the `picture-by-picture` token request so the mini player above the chat does not open.

### Usher and playlists

- Usher at `/api/channel/hls/` and `/api/v2/channel/hls/`.
- Reads the master line by line (`EXT-X-STREAM-INF` + URL) and maps `variant URL → stream`; media playlists are recognized through that map.
- Keeps the parameters of the original usher request to build backup URLs.

### Detection

- Playlist markers (`AdSignifiers`): `stitched-ad`, `EXT-X-CUE-OUT`, `twitch-stitched`, `EXT-X-DATERANGE:CLASS="twitch-maf-ad"`, `EXT-X-DATERANGE:CLASS="twitch-trigger"`.
- Not ads (`KnownNonAdSignifiers`): `twitch-session`, `twitch-stream-source`, `twitch-ad-quartile`, `twitch-assignment`.
- Ad URIs (`AdSegmentURLPatterns`): `/adsquared/`, `/_404/`, `/processing`.
- Confirmation: `X-TV-TWITCH-AD-AD-SESSION-ID`, `X-TV-TWITCH-AD-RADS-TOKEN`.
- Bare `stitched` is not a playlist marker; the comment above `AdSignifiers` says it caused false positives.

### Backups

- Order (`BackupPlayerTypes`): `site`, `popout`, `mobile_web`, `embed`; `autoplay` (360p) as last resort.
- Pins the type that worked; a contaminated type is skipped for 5 s.
- Variant chosen by codec family (`avc`, `hevc`, `av1`).
- `frontpage` and `picture-by-picture` are not in the list.

### No clean backup

- Removes ad segments, including ad `EXT-X-PART`, `EXT-X-TWITCH-PREFETCH` and `EXT-X-PRELOAD-HINT` lines, and injects a blank MP4 (`BLANK_MP4`). The viewer sees a black screen instead of the ad.
- Checked on 2026-10-08 (commit `60346357` of `brave/adblock-resources`): `stripAdSegments` keeps the `#EXTINF` and URI lines of ad segments and caches the URIs (120 s); the worker's `fetch` hook answers a cached URI with `BLANK_MP4`, an fMP4 init segment (`ftyp`, `moov` with an `mp4a` and an `avc1` track) with no samples, 1137 bytes. During ads every `EXT-X-TWITCH-PREFETCH` and `EXT-X-PRELOAD-HINT` line is removed, and `EXT-X-PART` lines with an ad URI.
- Reloads the player at the end of the break, at most one reload every 30 s (`ReloadCooldownSeconds`).

### A stuck player

- Checked on 2026-11-27 (commit `60346357` of `brave/adblock-resources`): `monitorPlayerBuffering` reads the player every 600 ms (`PlayerBufferingDelay`). When the position does not move and the buffer is under 0.5 s (`PlayerBufferingDangerZone`) in 3 reads in a row, it first sets the `<video>`'s `currentTime` to the start of a later range of `video.buffered` that begins over 0.5 s ahead ("Seeking past buffer gap"), then pauses and plays the player, at most once every 8 s, and reloads it at the third try. A player that stands with media ahead in its buffer is not covered (the buffer must be nearly empty).
- Purple's F-33 (`page/gap-jump.ts`, T-839) moves the playhead over such a hole, written from the behavior, no code copied.

### CSAI

- The `no-fetch-if, edge.ads.twitch.tv` rule blocks client-side ad requests.
- Upstream changelog (May 2026): on every channel they observed, breaks end with the playlist marked as an ad while the segments are live; the ad itself arrives through `edge.ads.twitch.tv`.

### Spoofing

- "Ad watched" reporting is off by default (`DisableAdSpoofing = true`) because it may fingerprint the user.

## The reference script's behaviors in Purple

Checked on 2026-12-06 and 2026-12-07 against the reference script and its changelog. Each behavior is written again in Purple, no code copied, behind a setting on by default as in the reference script ([features](feat.md)):

| Reference | Purple |
| --- | --- |
| `EarlyAdRelease`, `LiveMarkerBreakEnd` | F-38, F-39 (`player/early-release.ts`) |
| the hold of the backup when every type has ads | F-40, as an addition: the first token stays next to the new ones, which the merge needs |
| `autoplay` without `Authorization` | F-41 (Purple's own measure, B-065; the reference script asks `autoplay` with the page's headers) |
| `PrerollOnlyBackupPlayerTypes` (`site-PS4`), `channel_home_live`, `dashboard` in `BackupPlayerTypes` | F-42, F-43 |
| `nudgeStuckDecoder` | F-44 (`page/decoder-nudge.ts`) |
| post-break wedge recovery | F-45 (`page/post-break-wedge.ts`) |
| `startDriftCorrection` (`DriftCorrectionRate` 1.1) | F-46 (`page/drift-catch-up.ts`) |
| `shouldBlockVodAdRequest` | F-47 (`page/vod-ads.ts`), an empty 200 instead of a rejected request |
| `hideTwitchAdOverlays`, `getIndependentVideoAdLabel` (#249) | F-48 (`page/ad-overlays.ts`) |
| `removeClientSideAdSlotMarkers` | F-49 (`player/ad-markup.ts`) |
| `TwitchAdUrlRewriteRegex`, the `ADVERIFICATIONS` replacement | F-50 (`player/ad-markup.ts`) |
| `maskAsNative` | F-51 (`page/mask-native.ts`) |
| `fetchWithTimeout` (8 s) | F-52 |
| `FastAutoplayFirstTry` | F-53 (`player/fast-autoplay.ts`) |
| `EarlyReloadPollThreshold` (3) | F-54 (`player/early-reload.ts`) |
| the keys kept and the unmute around the reload, the 5.5 s backstop (#200), `RecoverFromSilentMute` | F-55 (`page/mute-restore.ts`), around Purple's soft reload |
| the `Worker` setter, `isValidWorker`, `reinsertWorkers` | F-56 (`page/worker-guard.ts`) |
| the 3000 ms post-reload resume and the tab-focus resume (with its focus retries) | F-57 (`page/play-resume.ts`); a pause up to 250 ms after Purple's play is the player's answer to it (Twitch's player pauses the `<video>` at a native play), not a new pause |
| the hidden-tab resume guard (issue #255, `DisableBackgroundResume`) | F-58 (`page/play-resume.ts`); the retries still due at the viewer's third pause are dropped |
| `isPlayerBufferingPause` | the viewer's pause in F-57, F-58 and F-55's backstop |
| `isFixedQualityPreference` (#342) | the reload writes `video-quality` only over a fixed quality (`page/player-reload.ts`) |
| the offline guard (`DisableOfflineGuard`) | F-45's actions skipped while `navigator.onLine` is false |

Already in Purple before: the ad segment URL patterns (`AdSegmentURLPatterns`, F-02), the backup chain with `autoplay` last (`PreferLowQualityBackup`, F-09), the swap to a backup at the first ad poll (`BackupSwapFirst`, E3), the pinned type (F-10), the popout page token (F-12), the variant by quality and codec family (F-11), relative URIs resolved (`absolutizePlaylistUris`, `resolveUri`), the gap seek (F-33).

Not brought:

- `replaceServerTimeInM3u8`: the reference script answers the usher request from a master it kept and puts the new response's `SERVER-TIME` in it; Purple answers each usher request with the master that request fetched (`worker.int.spec.ts`, "usher master freshness").
- Ad spoofing (`DisableAdSpoofing`, off by default in the reference script): out of scope.
- The capture and `[AD DEBUG]` log functions: their measures are in the level 3 soaks (T-847). That covers the capture's poll budget and the log lines for a frozen picture and for pauses the reference script did not cause: the diagnostic log's `stall` entry already records a picture standing while the time moves (F-31), and the level 3 recorder samples the `<video>`'s `paused`.

## Purple 2.6.7 vs Brave's script

| Point | Purple 2.6.7 | Brave's script |
| --- | --- | --- |
| Token hash | `0828119d…` | `ed230aa1…` |
| Token request headers | `Client-ID`, `Client-Integrity` | the five F-05 headers plus `Client-ID` |
| Where the token request runs | worker | main window |
| Backup types | `frontpage`, `picture-by-picture` | `site`, `popout`, `mobile_web`, `embed`, `autoplay` |
| Page token request | unchanged | `popout`, no `parent_domains` |
| Detection | `stitched`, `Amazon`, `DCM,` anywhere in the text | specific markers, per segment |
| No ads | playlist regenerated | original text |
| No clean backup | ad segments stay | blank segment |
| CSAI | not blocked | `edge.ads.twitch.tv` blocked |
| Usher v2 | no | yes |

## Licenses

- Purple Adblock: Apache-2.0 from 2.7.0 (GPL-3.0 before).
- `brave/adblock-resources`: MPL-2.0 (repository license; the script file has no header of its own). Its Twitch scriptlet is the maintained fork's file without its first line: the code is the TwitchAdSolutions contributors', under MIT.
- `ryanbr/TwitchAdSolutions` (upstream of the script, the maintained fork of `pixeltris/TwitchAdSolutions`, archived): MIT, Copyright (c) 2020-present TwitchAdSolutions Contributors, the same license in both repositories. Brave's Twitch scriptlet is the maintained fork's file without its first line (the uBO resource header), checked 2026-10-10 against the fork's commit `74f1248`.
- Purple reimplements the behavior described here. Code copied verbatim from the script goes in its own file with the source URLs (the maintained fork at the commit, the original project, Brave's copy) and the MIT notice, and is listed in `THIRD-PARTY-NOTICES.md`, which goes into every extension package; the userscript carries the MIT notice after its header (T-704).

## Links

- https://github.com/brave/adblock-resources
- https://github.com/brave/adblock-lists/blob/master/brave-lists/experimental.txt
- https://github.com/brave/adblock-lists/blob/master/brave-lists/brave-twitch.txt
- https://github.com/ryanbr/TwitchAdSolutions
- https://github.com/ryanbr/TwitchAdSolutions/blob/master/CHANGELOG.md
