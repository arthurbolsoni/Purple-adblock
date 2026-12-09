# Architecture

## Execution contexts

| Context | File | Runs in |
| --- | --- | --- |
| Content script | `platform/src/content-script.js` | extension isolated world; reads `storage` and answers `getSettings`; on Firefox before 128 also adds `app/bundle.js` to the page |
| Page | `serviceWorker/src/index.ts` (built into `bundle.js`) | twitch.tv main world, `document_start`: a `MAIN` world content script on Chromium and on Firefox 128 and later (MV2 too), a `<script>` added by the content script on earlier Firefox, `@run-at document-start` in the userscript |
| Worker | `serviceWorker/src/app.worker.ts` → `bootstrap.ts` + modules (built into `app.worker.js`) | inside the Twitch player worker, ahead of the original script |
| Popup | `platform/src/common/js/popup.js` (+ `i18n.js`) | extension popup |
| Export page | `platform/src/common/js/export.js` (+ `diag-format.js`, `i18n.js`) | an extension page in a tab, opened by the popup for one channel's log (F-31) |
| Background | `platform/src/app/background.js` (+ `diagnostics.js`) | the MV3 service worker on Chromium, an MV2 event page on Firefox: draws the icon's badge (F-30) and stores the diagnostic log (F-31) |

The userscript has no content script, popup or background script: `bundle.js` is the whole script and settings use their defaults.

## Current flow

1. `app/bundle.js` runs in the page before Twitch's scripts create the player workers (T-111). On Firefox before 128, which ignores `world`, the content script adds it as a `<script>` without waiting for `storage`; from 128 it finds the bundle among the content scripts of `runtime.getManifest()`, which Firefox lists as full `moz-extension://` URLs (T-830).
2. `index.ts` replaces `window.Worker`. When a worker is created, it downloads the script with a synchronous XHR and builds a blob with `app.worker.js` followed by the original script. If the download fails, the worker starts from the original URL.
3. The page answers `fetch` and XHR to `edge.ads.twitch.tv` with an empty 200 while `blockCsai` holds (`page/fetch-hook.ts`, `page/xhr-hook.ts`, T-301); on Chromium a static rule (`rules.json`, T-302) blocks what the hooks do not see. The content script sends the settings to the page as soon as storage answers, again when a worker asks, and whenever a stored setting changes (`storage.onChanged`, T-602).
4. In the page, `page/buffer-removal.ts` hooks `MediaSource.addSourceBuffer` and `SourceBuffer.remove`: on a SourceBuffer with both tracks (an fMP4 channel's), a removal from the buffered start starts at 0 and one to the buffered end goes to the end, while `widenBufferRemovals` holds (F-29, T-829). `page/gap-jump.ts` (F-33, `jumpBufferGaps`) reads each `<video>` every 500 ms and moves one that stood still for 1 s at a hole in its buffered ranges to the start of the next range (T-839). `page/stuck-restart.ts` (F-36, `restartStuckPlayer`) pauses and plays the Twitch player (`page/player-reload.ts`) when a `<video>` that plays holds 8 s or more ahead and has not moved for 6 s (T-841).
5. Every worker built this way joins a `WorkerRegistry` (`page/worker-registry.ts`) after the page's first message to it (the player's init), and leaves it on `terminate()` (T-107). Nothing from Purple reaches a worker before that message. On a direct channel load the player creates two workers. The page `fetch` hook (`page/fetch-hook.ts`, T-106) is installed when the bundle loads; it reads only the `https://gql.twitch.tv/integrity` response, from a clone, and the request headers of `https://gql.twitch.tv/gql` calls (F-05, T-401), and gives every response to the page unchanged. With `forcePopoutToken`, it rewrites the `playerType` of the page's `PlaybackAccessToken` operations to `popout`, `picture-by-picture` excepted (F-12, T-408).
6. In the worker, `app.worker.ts` calls `bootstrapWorker(self)`, which keeps the original `fetch` as `self.request`, creates `AppController` and replaces `fetch` with a dispatcher over the `@Fetch` routes (first match in declaration order):
   - an ad URI Purple listed for the blank segment (F-14) → `onBlankSegment` → `BLANK_MP4`, with no request to Twitch (T-502);
   - `usher.ttvnw.net/api/channel/hls/` and `usher.ttvnw.net/api/v2/channel/hls/` (except `picture-by-picture`) → `onChannel` → `Player.setChannel` with the channel from the URL path (T-103); with `forcePopoutToken`, `parent_domains` leaves the request first (F-12, T-408); the request URL is kept for the backups' usher requests (F-08, T-404); the master's variants are kept, so their media playlists are routed by URL (T-407), and a new master clears the numbering state of F-23 and F-24; with `prewarmAtLoad`, tokens are requested for the backup types with no stored master (F-22, T-812);
   - `ttvnw.net/v1/playlist/`, or a variant URL of the player's master → `onFetch` → `Player.onFetch`; an exception returns Twitch's playlist;
   - `picture-by-picture` → `onChannelPicture` → stores the PbP stream and returns an empty response; with `prewarmBackups`, tokens are requested for the backup types with no stored master, a few seconds before a possible midroll (F-19, T-409).
7. `Player.onFetch` (classes from `ad-detector.ts`, T-201; with a stitched-ad marker, segments titled other than `live`, inside a `twitch-stitched-ad` range or under a non-live stream source are ads, T-203):
   - no stream stored for the channel (playlist before the usher) → original text;
   - `MARKED_LIVE` (markers over live segments) → original text, no backup lookup, no pause/play (T-202); a stitched break announced past the last segment (B-034) loses the prefetch, preload and part lines after the announcement, and their URIs are answered blank (F-14);
   - channel on the whitelist → original text (never reached in 2.6.7, C-10; the worker keeps the `setSettings` value since T-602);
   - no ads → original text (T-101);
   - ads → the backup chain over `backupPlayerTypes` (F-09: `site`, `popout`, `frontpage`, `mobile_web`, `embed`, `picture-by-picture`, then `autoplay` as `android` with `lowQualityFallback`; T-405, T-819), with the type of the last clean 720p backup first (F-10, T-406) and the types whose backup had ads in the last 5 s left out. The first type is asked alone; when it gives no backup to use, with `parallelBackupFetch` the others are asked at once and their answers taken in that order (F-26, T-823). Variants are read with `m3u8-parser` (T-104) and picked in the quality and codec family of the variant the player polls (F-11, T-407). A backup is clean with no ad segment and no stitched-ad marker, so one announcing its own break is skipped (T-204); a type without a clean backup gets a new token. The first clean backup replaces the whole playlist (E4), with its `MEDIA-SEQUENCE` shifted to the number the page's playlist gives the same date-time (F-23, T-817); at a switch of source, one that lists nothing past the player's newest number waits for a type ahead of it, and is used when none is (F-25, T-820);
   - none clean → `mergeM3u8Contents` edits the main playlist's lines: each ad segment with a live backup segment less than half a segment away gets the nearest one's `#EXTINF` and URI lines, with that backup's `EXT-X-MAP` when it differs and the main one back after it (F-13, T-501); every other line stays (T-101); ad segments on both sides come from the detector (T-203);
   - ad segments left → with `stripFallback`, their lines stay and their URIs, with any `EXT-X-MAP` only they use, are answered with the blank segment; part, preload and prefetch lines that point at ad media go (F-14, T-502). This also covers the first poll of a break, before any backup token is ready.
8. `Player` keeps the source (the page's playlist or a backup variant) and the newest number of the last playlist it gave the player. When a change of source brings that number down (after a preroll played on backups the page's playlist numbers from 0, B-029), the player gets pause and play once (F-24, T-818). At the edges of a break (`ad-break.ts`) the player gets pause and play only with `pausePlayOnBreaks` (E6, F-21, off since T-809); with `reloadAfterAd`, a reload by the page at the end of a break instead (F-15, T-601).

9. While `diagnostics` holds (F-31), `page/diagnostics.ts` writes a log of the channel: it receives the worker's `purpleEvent` and `adState` (with the break's `kind`) from `index.ts`, and Purple's own pause, play and reload; it watches the largest `<video>` once a second while one exists, maps it to its SourceBuffers through `addSourceBuffer` and `URL.createObjectURL`, and reads Twitch's ad UI and error overlay from the DOM. It posts `{ type: "purpleDiag", entries }` to the window at most once a second (errors at once), from the first `setSettings` on or after 5 s without one. The content script checks their shape and sends them to the background script every 30 s, at once for an error and on `pagehide`; the background script checks each entry, scrubs its strings and stores it in IndexedDB (`purple-diagnostics`: `entries` with indexes `[channel, at]` and `at`, and `channels`), none from incognito tabs, 7 days and 4000 entries per channel. The popup and the export page read the same database from the extension's origin; the export page builds the `.txt` there. Nothing leaves the browser.

## Current messages

| From → to | Message | Effect |
| --- | --- | --- |
| worker → page | `{ type: "getSettings" }` | page forwards `window.postMessage({ type: "getSettings" })`; the content script answers once `storage` has answered, with `whitelist`, `toggleProxy`, `proxyUrl`, `debug` (logs and events, C-09, F-17), `blockCsai`, `backupPlayerTypes`, `lowQualityFallback`, `pinBackupPlayerType`, `stripFallback`, `forcePopoutToken`, `reloadAfterAd`, `pausePlayDelayMs`, `prewarmBackups`, `stripAdMarkers`, `pausePlayOnBreaks`, `prewarmAtLoad`, `alignBackupSequence`, `restartOnSequenceBack`, `skipBackupBehind` and `parallelBackupFetch` |
| content script → page | `{ type: "setSettings", value }`, also on every change to a stored setting (T-602) | page sends `{ funcName: "setSettings", value }` to every registered worker; the worker's player keeps `value` |
| page → worker | `{ funcName: "setIntegrity", value }` | sent to every registered worker; the worker stores the integrity token |
| page → worker | `{ funcName: "setGqlHeaders", value }`, when a page GQL request changes one of the F-05 headers | sent to every registered worker; its token requests send them; a `Client-Integrity` among them becomes the integrity token (T-401) |
| page → worker | `{ funcName: "setGqlBridge", value: true }`, when the bundle loads | sent to every registered worker (replayed to later ones); its GQL requests go through the page from then on (T-402) |
| worker → page | `{ type: "gqlRequest", id, body, headers }` | the page runs it with its fetch from before Purple's hook and answers `{ funcName: "gqlResponse", value: { id, status, body } }` (or `status: 0, error`) to that worker; the worker sends the request itself after 5 s without an answer (T-402) |
| worker → page | `{ type: "pause" }`, `{ type: "play" }`: at a change of source with lower numbers (F-24), at the break edges with `pausePlayOnBreaks` (F-21), after a reload the page could not do (F-15) | page sends `{ funcName: "pause" \| "play", id }` to the worker that asked (player's internal RPC), with the `id` of the last `create` the page sent that worker, 1 before any (C-12) |
| worker → page | `{ type: "reload" }`, at the end of a break with `reloadAfterAd` | page runs a soft `setSrc` on Twitch's player state and answers `{ funcName: "reloadResult", value: { ok } }` to the worker that asked; with `ok: false` (no player state found) the worker pauses and plays (F-15, T-601) |
| player worker → page | `PlayerQualityChanged`, `arg.key === "quality"` | page sends `{ funcName: "setQuality", value }` to every registered worker |
| player worker → page | `arg.key === "state"` | page sends `{ funcName: <state> }` to the worker that sent it |
| worker → page | `{ type: "purpleEvent", event }`, with `debug` on or `diagnostics` not false | with `debug` on, page keeps the last 500 in `window.__purple.events` (F-17); with `diagnostics`, `page/diagnostics.ts` turns them into log entries (F-31) |
| worker → page | `{ type: "adState", blocking }`, when its main playlist enters or leaves a break Purple blocks (F-30), with any setting | the page keeps which workers are blocking (`page/ad-state.ts`) and, when the page's state changes, sends `window.postMessage({ type: "adState", value })` |
| page → content script → background | `{ type: "adState", value }`, then `runtime.sendMessage({ type: "adState", blocking })` | the background script sets or clears the badge on that tab's icon, unless the stored `adBadge` is false |
| page → content script → background | `{ type: "purpleDiag", entries }`, then `runtime.sendMessage({ type: "diag", entries })` (F-31) | the background script stores the entries that pass its check, per channel, for 7 days |
| worker → page | `{ type: "backupSessions", channel, sessions }`, when its backup sessions to keep change and every minute (F-60, with `keepBackupSessions`) | the page keeps the newest per channel (`page/kept-sessions.ts`) for the workers created later; with the extension it posts `{ type: "purpleKeptSessions", channel, sessions }`, which the content script checks and stores (`keptBackupSessions`); in the userscript it writes the tab's `sessionStorage` |
| content script → page → worker | `{ type: "keptSessions", value }` at the load (F-60), then `{ funcName: "setKeptSessions", value }` | the page checks it and sends it to every registered worker (replayed to later ones); the worker adds the channel's sessions to its stream at the usher request |

The last `setSettings`, `setIntegrity`, `setQuality` and `setKeptSessions` are replayed to a worker created later.

## Target flow

E-xx are existing strategies; F-xx and C-xx are features and fixes from `docs/feat.md`.

### Page (`index.ts`)

- Worker registry (C-07): every created worker is registered; settings, headers and quality messages go to every live worker.
- `fetch` and XHR hooks limited to target URLs (C-06):
  - Twitch GQL: captures headers (F-05) and rewrites the page token request to `popout` without `parent_domains` (F-12, PbP excluded);
  - `gql.twitch.tv/integrity`: captures the integrity token (E9);
  - `edge.ads.twitch.tv`: blocked (F-04).
- GQL executor for worker requests, using the page credentials (F-06).
- Ad break state machine (`ad-break.ts`, in the worker): pause/play (E6) with `pausePlayOnBreaks` (F-21), optional reload (F-15).
- Player reload (F-15, T-601): the page finds Twitch's player state in the React tree under `#root` (a node with `setSrc` and `setInitialPlaybackSettings`, as Brave's script does) and calls `setSrc({ isNewMediaPlayerInstance: false, refreshAccessToken: false })`, then `play` on the media player instance. The worker cannot reach the player's React state, and a pause/play through the worker RPC does not reload the source, so the reload runs in the page. Chosen over a hard reload with a new token: a new token can bring a preroll.
- With `debug` on, worker events kept in `window.__purple.events` (F-17), read by the browser tests.

### Worker

```
intercepted fetch
 ├─ usher /channel/hls/ (v1 and v2) → stores channel, variants and usher params (C-03, C-04, F-08); backup tokens (F-22)
 ├─ picture-by-picture             → stores PbP stream (E10); backup tokens (F-19)
 └─ media playlist (URL from the master, or the v1/playlist pattern)
      └─ detector (F-02, F-03)
           ├─ NONE         → original text (F-01)
           ├─ MARKED_LIVE  → original text; the CSAI ad is handled by F-04
           └─ SSAI
                ├─ backups by playerType (E3, F-07..F-11): the first type alone, then the others at once (F-26)
                │    └─ first clean one in F-09's order, not behind the player (F-25), numbered as the page's
                │       playlist (F-23) → replaces the playlist (E4)
                ├─ none clean → merge by time (E5, F-13)
                └─ ad segments left → their URIs answered with the blank segment in the worker (F-14)
      └─ playlist given to the player: a change of source with lower numbers restarts the player (F-24)
```

Any exception on this path returns Twitch's original response (rule 5 in `CLAUDE.md`).
