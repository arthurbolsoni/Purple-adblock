# Tasks

Status: `[ ]` open, `[~]` in progress, `[x]` done. Each task lists the tests that close it (`docs/tests.md`): TS-xxx (level 1, `bun test`), L2-xx (player + server), L3-xx (live site), `cargo test` for `sim/`. A task is not ticked until those tests pass.

Phases run in order. Inside a phase, the "Depends on" column says what must come first.

## Overview

| Phase | Tasks | Depends on |
| --- | --- | --- |
| 0. Test base (level 1) | T-001 to T-003, T-010 | - |
| 0b. Levels 2 and 3 | T-004 to T-009 | - (parallel with phases 1 to 7) |
| 1. Fixes to existing code | T-101 to T-111 | Phase 0 |
| 2. Detection | T-201 to T-204 | T-101 |
| 3. CSAI blocking | T-301, T-302 | T-106 |
| 4. Backup streams | T-401 to T-410 | T-104, T-105, T-106, T-107 |
| 5. Playlist assembly | T-501, T-502 | T-101, T-201 |
| 6. Player control and settings | T-601 to T-610 | T-107, T-201 |
| 7. Build and release | T-701 to T-708 | Phase 0 |
| 8. Investigations | T-801 to T-832 | - |

## Phase 0: test base

### T-001 Move the suite to `bun test`
- [x] Status · done 2026-10-03: `bootstrapWorker` lives in `serviceWorker/src/bootstrap.ts`; modules receive the scope (`WorkerContext` in `serviceWorker/src/scope.ts`) instead of reading globals; the `TARGETDURATION` spec expects `5`, the current default; findings in `docs/findings/2026-10-03-worker-unit-tests.md`
- Files: `package.json`, `bunfig.toml` (new), `serviceWorker/test/preload.ts` (new), `jest.config.js` (removed), `serviceWorker/src/decorator/*.ts`, `serviceWorker/src/app.worker.ts`, `serviceWorker/test/unit/modules/player/player.spec.ts`, `serviceWorker/test/unit/modules/stream/stream.spec.ts`, `serviceWorker/test/unit/modules/player/m3u8.spec.ts`
- Done when:
  - `bunfig.toml` sets `[test] preload` to `serviceWorker/test/preload.ts`, which registers the `?raw` plugin;
  - `jest`, `@swc/jest`, `@types/jest`, `@types/mocha` and `jest.config.js` are gone (Jest comes back only under the fallback rule in `docs/tests.md`); `@happy-dom/global-registrator` is added for page tests;
  - specs import from `bun:test`;
  - `@Fetch` and `@Message` store metadata on the class; `createRouter(controller)` and `bindMessages(scope, controller)` do the registration, so tests build fresh instances without re-importing modules;
  - `app.worker.ts` is split into `bootstrapWorker(scope)` (exported, no side effects on import) and an entry that calls `bootstrapWorker(self)`;
  - `player.spec.ts` (today a copy of `m3u8.ts` with no tests) and `stream.spec.ts` (empty) hold real tests for `Player` and `Stream`;
  - the `generateM3u8` test expecting `TARGETDURATION:0` is revisited together with T-101;
  - `package.json` has `test` (`bun test`) and `test:coverage` (`bun test --coverage`);
  - `bun test` exits with code 0.
- Tests: TS-001

### T-002 Fixtures and harness
- [x] Status · done 2026-10-04: fixtures hand-written from `docs/server/` (provenance in `serviceWorker/test/fixtures/README.md`), plus `master-video-weaver.m3u8` for the 2.6.7 variant regex; harness adds `fixtures.ts` and `console.ts`; integration specs characterize the 2.6.7 worker pipeline, `index.ts` and `content-script.js`
- Files: `serviceWorker/test/fixtures/`, `serviceWorker/test/harness/`
- Done when the fixtures and harness pieces listed in `docs/tests.md` exist and each one is used by at least one test.
- Tests: TS-002

### T-003 Local checks before every commit
- [x] Status · done 2026-10-04: a commit with a failing test was blocked by the hook (exit 1, HEAD unchanged)
- Files: `.githooks/pre-commit` (new), `package.json`, `.gitattributes`
- Tests run on this machine. Since T-884 GitHub Actions runs them too.
- Done when:
  - `bun run check` runs every local check (`bun test` now; `cargo test` for `sim/` joins it with T-006);
  - `.githooks/pre-commit` runs `bun run check`; `bun run hooks:install` sets `core.hooksPath` to `.githooks` (once per clone);
  - a failing test blocks the commit.
- Tests: TS-003

### T-010 Properties and models of Purple's protocols
- [x] Status · done 2026-11-08: 18 fast-check properties in 4 `*.prop.spec.ts` files over generated Twitch-shaped playlists (`harness/arbitraries.ts`), one seed per run. Four Quint models in `test/model/`, each with a replay of its traces on the real code under `bun run check` (80 traces): Player's poll logic with its backup tokens (`player.qnt`), AdBreak (`ad-break.qnt`), the GQL bridge (`gql-bridge.qnt`), the page and its workers (`page-workers.qnt`). `bun run model:check` and `bun run model:verify` found T-831 (`recordedIsDelivered`, `noWait`) and T-832 (`noRepeat`), fixed the same day; after the fix the three hold in every state. In every state of the `exhaustive*` modules (limits in `docs/tests.md`): AdBreak's invariants, the bridge's, `page-workers`' four (`notToSecondPlayer` once the model let the page create no player under the id of a living one, what soaks e, f and g show; with that case allowed it breaks in 10 steps) and `player.qnt`'s five (one token; `serverOrToken` with 2). Not checked in every state: `player.qnt` with 2 tokens, other than `serverOrToken` (random runs only). Every change made to the code that changes its behavior failed a replay (`docs/tests.md`, "Properties and the Quint models")
- Origin: 2026-11-07, a study of formal methods for Purple: model checking found T-831 and T-832, which the example-based tests did not cover.
- Files: `package.json` (`fast-check` 4.10.2, `model:traces`, `model:check`, `model:verify`), `serviceWorker/test/harness/property.ts`, `serviceWorker/test/harness/arbitraries.ts`, `serviceWorker/test/unit/**/*.prop.spec.ts`, `serviceWorker/test/model/`, `serviceWorker/test/integration/*-model.int.spec.ts`, `serviceWorker/test/integration/page.int.spec.ts` ("against the Quint model")
- Done when: the properties pass under `bun test` with the fixed seed and with random seeds at 5000 cases; each replay passes on every trace and fails when the code it covers changes its behavior; `bun run model:check` and `bun run model:verify` report the invariants T-831 and T-832 break.
- Tests: TS-010

## Phase 0b: levels 2 and 3

Runs in parallel with phases 1 to 7. Phase 1 to 6 tasks list L2/L3 scenarios that become required once these tasks are done.

### T-004 Browser harness (nodriver + Edge)
- [x] Status · done 2026-10-07: harness in `e2e/` (hidden desktop, both modes, recorder with a worker log, warm-up that turns on developer mode); L3-01 passed in both modes after T-103, T-107 and T-111, also on fresh profiles ([finding](findings/2026-10-07-e2e-harness.md))
- Files: `e2e/` (new), `package.json` (`e2e` script calling `python e2e/run.py`, `e2e:build`), `platform/tampermonkey/build.js` (optional output path, so the e2e build goes to `dist/`)
- Done when:
  - nodriver starts Edge with `user_data_dir=~/nodriver/profile-edge-purple`, a profile used only by these tests;
  - no other extension runs: every launch passes `--disable-component-extensions-with-background-pages`; extension mode adds `--load-extension=<build> --disable-extensions-except=<build>`; userscript mode adds `--disable-extensions` and injects the built userscript with `Page.addScriptToEvaluateOnNewDocument`;
  - before launching, leftover `msedge.exe` processes whose command line contains `profile-edge-purple` are stopped (only those);
  - on Windows, Edge starts on a separate hidden Win32 desktop (`CreateDesktopW` + `STARTUPINFO.lpDesktop`; not headless), so runs never show a window or take the user's input; pages get focus emulation (`Emulation.setFocusEmulationEnabled`);
  - a fresh profile gets one warm-up launch before assertions;
  - state is read as JSON (hook installed, video state, overlays, `window.__purple.events` once T-110 exists); no screenshots;
  - L3-01 passes in extension and userscript modes.
- Tests: L3-01

### T-005 Level 3 recorder
- [x] Status · done 2026-10-08: `e2e/record.py` (record or extension mode, dedicated or fresh profile, `--technique` kept in the manifest; `-` takes a directory channel). Fetch at the response stage on usher, media playlists, segments, GQL and `edge.ads`, each paused request continued in its own task; twitch.tv loads once before Fetch is on (a navigation from `about:blank` with Fetch on never returned). The manifest marks segment, map and prefetch URIs as ads with the worker logger's rule and gives the usher query without `token`, `sig`, `play_session_id` and `p`. L3-10 run (120 s, fresh profile, Purple off): Q-005 values and Q-002 poll interval recorded; B-046 (prefetch URIs on fMP4) and B-047 (`rufio` `POST`s) are new ([finding](findings/2026-10-08-l3-recorder.md))
- Depends on: T-004
- Files: `e2e/record.py` (new)
- Done when:
  - `python e2e/record.py <channel> --seconds N [--with-purple] [--technique TR-xxx]` intercepts usher, media playlists, segments, GQL `PlaybackAccessToken` and `edge.ads.twitch.tv` with `Fetch` and keeps every request flowing;
  - each response is saved with its offset from session start in `~/purple-recordings/<date>-<channel>/` (`manifest.json` + bodies), outside the repo;
  - the manifest marks which segment URIs are ads (F-02 markers) and logs the full usher URL and master (sanitized copies feed Q-005 and Q-011);
  - one L3-10 run produces a finding in `docs/findings/` and updates `docs/server/behaviors.md`, `docs/server/techniques.md` and `docs/server/open-questions.md`.
- Tests: L3-10

### T-006 `sim/` server (Rust)
- [x] Status · done 2026-10-08: axum server (`sim/src/server.rs`) for usher v1 and v2 (a session per token, with its playerType), media playlists on one stream clock with breaks on each token's timeline (SSAI with the stitched-ad and stream-source markers, or a `twitch-maf-ad` slot), segments from `sim/media/`, GQL `PlaybackAccessToken` (batches, `PersistedQueryNotFound`, per-playerType errors), `/integrity`, `edge.ads`, the player's `/probe` and `*.live-video.net` reports; `/_sim/scenario`, `/_sim/log` (each request with its URL, headers, time, ad flag, session, GQL body). Scenarios `sim/scenarios/l2-01` to `l2-07`. `cargo test`: 18 unit and 6 server tests, in `bun run check`. L2-01 passed twice
- Files: `sim/` (new Cargo project)
- Done when:
  - a scenario file (`sim/scenarios/*.json`) describes the stream timeline (live and ad periods, SSAI or CSAI), the variants and codecs, the response per `playerType`, and GQL errors;
  - endpoints follow `docs/server/endpoints.md`: usher v1 and v2 (master), media playlists generated on a live clock with the tags in `docs/server/playlists.md` and the ad markers in `docs/server/ads.md`, segments from `sim/media/`, GQL `PlaybackAccessToken` per `playerType`, `/integrity`, `edge.ads.twitch.tv`;
  - `/_sim/scenario` loads a scenario and `/_sim/log` returns every request received (URL, headers, time, whether the URI is an ad);
  - every behavior it reproduces has its scenario ID written in the "sim" column of `docs/server/behaviors.md`;
  - `cargo test` covers playlist generation, the timeline, token responses and the request log.
- Tests: `cargo test`, L2-01

### T-007 Synthetic media
- [x] Status · done 2026-10-08: `cargo run --release --manifest-path sim/Cargo.toml --bin media` (`sim::media`) writes `sim/media/` with ffmpeg: `live-720p`, `live-360p` (60 s, `testsrc2` and 440 Hz) and `ad-720p`, `ad-360p` (16 s, SMPTE bars and 880 Hz) in H.264 main/AAC MPEG-TS, and `live-720p-hevc`, `ad-720p-hevc` in HEVC (`hvc1`)/AAC fMP4 with `init.mp4`; 2 s segments, one keyframe each; ffmpeg runs in each folder (given a Windows path it wrote `init.mp4` to its working directory). `tests/media.rs` encodes 2 s of each and checks container and codecs with ffprobe, and that live and ad differ (about 2 s per run, in `bun run check`)
- Files: `sim/media.sh` or `sim/src/bin/media.rs` (new), `.gitignore`
- Done when:
  - ffmpeg generates into `sim/media/` (gitignored): live and ad renditions in H.264/AAC MPEG-TS at the variant sizes used by the scenarios, and an HEVC rendition in fMP4 with an init segment for `EXT-X-MAP`;
  - live and ad segments differ in content so a frame can be told apart if ever needed;
  - a `cargo test` checks the generated files exist with the expected container and codec (ffprobe).
- Tests: `cargo test`

### T-008 Isolated player page
- [x] Status · done 2026-10-08: `sim/page/index.html`, served by `sim/` at `/page/`: Purple's bundle (`/page/purple.js`, from `serviceWorker/dist/bundle.js`) unless `purple=0`, then `/integrity`, a `PlaybackAccessToken` request as `site` (Purple's page hook sends it as `popout`, T-408), the v2 usher URL with that token, and the IVS player SDK (`amazon-ivs-player` 1.57.0 installed with bun in `sim/page`, bundled into `ivs.js`, both gitignored). L2-01: the SDK's worker created through Purple's injector with Purple booted, the video playing, no request to Twitch
- Depends on: T-006, T-007
- Files: `sim/page/` (new)
- Done when:
  - `sim/` serves a page that runs Purple's bundle first, then the Amazon IVS player SDK (`amazon-ivs-player`, installed with bun, not committed), and loads `https://usher.ttvnw.net/api/channel/hls/<scenario channel>.m3u8`;
  - the page never contacts twitch.tv;
  - L2-01 passes: Purple's hook attached to the SDK worker, video playing.
- Tests: L2-01

### T-009 Level 2 routing to `sim/`
- [x] Status · done 2026-10-08: the CDP `Fetch` bridge (`e2e/sim.py`), not host mapping (no request reached a local server that way on 2026-10-03): every request to `*.twitch.tv`, `*.ttvnw.net` and `*.live-video.net` from the page and the SDK's worker, preflights included, is answered from `sim/`; the `sim` mode of `e2e/lib.py` leaves only `127.0.0.1` resolvable, and level 2 runs on fresh profiles. L2-01 to L2-08 passed (2026-10-08, one run each; L2-01 twice before), after two fixes to `sim/` they showed: a finished break leaves the whole window live, and the live loop is 6 minutes (the IVS player paused where the 60 s loop wrapped) ([finding](findings/2026-10-08-level2-player-page.md))
- Depends on: T-006
- Files: `e2e/lib.py`, `sim/src/`
- Done when:
  - requests to `*.ttvnw.net`, `gql.twitch.tv` and `edge.ads.twitch.tv` from the isolated page reach `sim/` under their real hostnames, so Purple's URL matching runs unchanged;
  - first option: Edge host mapping with the `sim/` certificate accepted (see `docs/findings/2026-10-03-host-resolver-mapping.md`); otherwise a CDP `Fetch` bridge answering those requests from `sim/`;
  - the choice and the reason are written to a finding;
  - L2-02 to L2-08 run.
- Tests: L2-01 to L2-08

## Phase 1: fixes to existing code

### T-101 Untouched playlist without ads; merge keeps tags
- [x] Status · C-01, F-01 · E5 · done 2026-10-07: L3-01 passed in 8 of 8 runs (16 loads, 2 of them with ad markers) after the change, against 1 of 8 loads with ads before ([finding](findings/2026-10-07-backups-and-rewritten-playlists.md)); `generateM3u8` and `printViewAds` removed
- Context: on fresh profiles the player often does not start on playlists rewritten by `generateM3u8`, with or without ads ([finding](findings/2026-10-07-backups-and-rewritten-playlists.md)).
- Files: `serviceWorker/src/modules/player/m3u8.ts`, `serviceWorker/src/modules/player/player.ts`
- Done when:
  - with no ads, `Player.onFetch` returns exactly the text it received;
  - with ads, the output keeps `EXT-X-VERSION`, `EXT-X-MAP`, `EXT-X-PROGRAM-DATE-TIME`, `EXT-X-TWITCH-PREFETCH`, `EXT-X-PRELOAD-HINT`, `EXT-X-PART`, `EXT-X-DATERANGE`, `EXT-X-DISCONTINUITY` and unknown tags;
  - output is produced by editing the lines of the original text, not by `generateM3u8`;
  - `#EXTINF` is written as `#EXTINF:<duration>,<title>`.
- Tests: TS-101, L3-01

### T-102 Worker router
- [x] Status · C-02 · E2 · done 2026-10-07: routes without `ignore` no longer drop URLs containing "null" (an opaque playlist path can); `URL` and `Request` inputs are routed and reach the network as the same object; L3-01 passed in both modes
- Files: `serviceWorker/src/bootstrap.ts`, `serviceWorker/src/decorator/handler.decorator.ts`, `serviceWorker/src/app.controller.ts`, `serviceWorker/src/url.ts` (new)
- Done when:
  - a route without `ignore` is not compared against the string `"null"` (channel `nullbyte` goes through the usher hook);
  - `fetch(Request)` and `fetch(URL)` are routed by their URL;
  - an unrouted URL goes to `global.request` with the same arguments.
- Tests: TS-102

### T-103 Channel from the usher; missing stream
- [x] Status · C-03 · E2, E3 · done 2026-10-07: both usher paths routed; on twitch.tv the player no longer stops on ad playlists (L3-01 run D in the [finding](findings/2026-10-07-e2e-harness.md); the extension's direct load still fails the injection check, T-111)
- Files: `serviceWorker/src/app.controller.ts`, `serviceWorker/src/modules/player/player.ts`
- Context: the Twitch page requests usher v2. With Purple in the player worker, an ad playlist throws in `fetchm3u8ByStreamType` and the player stops with Error #2000 ([finding](findings/2026-10-07-e2e-harness.md)).
- Done when:
  - the usher route matches `/api/channel/hls/` and `/api/v2/channel/hls/`;
  - the channel name comes from `new URL(url).pathname`, not from a regex over the full URL;
  - a media playlist that arrives before the usher (no stream stored) returns the original text without throwing;
  - an error while handling a media playlist returns Twitch's playlist (CLAUDE.md rule 5).
- Tests: TS-103, L3-01

### T-104 Master variants through the parser
- [x] Status · C-04 · E3, E8 · done 2026-10-07: the backups load on twitch.tv (they mostly carry ads, B-012); L3-01 passes together with T-101, which fixed the stall the backups exposed ([finding](findings/2026-10-07-backups-and-rewritten-playlists.md))
- Files: `serviceWorker/src/modules/stream/stream.ts`, `serviceWorker/src/modules/stream/master.ts` (new), `serviceWorker/src/modules/stream/interface/stream.types.ts`, `serviceWorker/src/modules/player/player.ts`, `serviceWorker/src/app.controller.ts`, `serviceWorker/src/decorator/handler.decorator.ts`
- Done when:
  - `setStreamAccess` reads `EXT-X-STREAM-INF` and `EXT-X-MEDIA` with `m3u8-parser` and stores quality (`NAME`/`VIDEO`), resolution, codecs and URL;
  - the current regex becomes a fallback, used only when the parser finds no variants;
  - a `variant URL → stream` map identifies media playlists by URL (the current `v1/playlist` route stays as fallback);
  - a master without variants creates no `Server`; `request(undefined)` never happens;
  - variant URLs on `<edge>.playlist.ttvnw.net` (B-003) are read, not only `https://video…` (Q-013);
  - a network error on one backup drops only that backup;
  - `bestQuality()` is the variant with the highest bandwidth (masters are not sorted by quality).
- Tests: TS-104, L3-01

### T-105 Token requests without duplicates
- [x] Status · C-05 · E3 · done 2026-10-07: a token request in flight for a playerType is shared; a new token replaces the playerType's server; L3-01 passed on 2 fresh profiles ([finding](findings/2026-10-07-backups-and-rewritten-playlists.md))
- Files: `serviceWorker/src/modules/stream/stream.ts`, `serviceWorker/src/modules/player/player.ts`
- Done when:
  - at most one `createStreamAccess` is in flight per channel and playerType;
  - a playerType does not pile up duplicate `Server` entries;
  - a GQL failure is logged and does not throw.
- Tests: TS-105, L3-01

### T-106 Page fetch hook limited to target URLs
- [x] Status · C-06 · E9 · done 2026-10-07: only `/integrity` is a target for now (GQL with T-401, `edge.ads.twitch.tv` with T-301); the hook is installed when the bundle loads, so the token from the directory page reaches the player after client-side navigation; L3-01 passed 6 of 6 runs ([finding](findings/2026-10-07-page-hook-and-early-messages.md))
- Files: `serviceWorker/src/index.ts`, `serviceWorker/src/page/fetch-hook.ts` (new)
- Done when:
  - only target URLs (`gql.twitch.tv/integrity`, GQL, `edge.ads.twitch.tv`) reach the hook logic; every other call returns the original `Response` unread;
  - integrity capture reads `response.clone()`;
  - 204/304 and binary responses reach the page untouched;
  - URLs inside `Request` or `URL` objects are recognized.
- Tests: TS-106, L3-01

### T-107 Worker registry
- [x] Status · C-07 · E1 · done 2026-10-07: on a direct load with a preroll, the second player worker's pause/play went unanswered and the player stalled at `readyState 0` once T-111 put Purple in both workers; fixed ([finding](findings/2026-10-07-e2e-harness.md))
- Files: `serviceWorker/src/index.ts` (extract into `serviceWorker/src/page/worker-registry.ts`)
- Done when:
  - every created worker is registered and removed on `terminate()`;
  - `setSettings`, headers, integrity and quality reach every live worker, including ones created later;
  - a message from a worker is answered to that worker, not to the first one;
  - if the XHR for the worker script fails, the worker is created with the original URL;
  - nothing from Purple reaches a worker before the page's first message to it (the player's init): a `setIntegrity` sent first killed the player worker ([finding](findings/2026-10-07-page-hook-and-early-messages.md)).
- Tests: TS-107, L3-01

### T-108 Segment title without a raw-URI regex
- [x] Status · C-08 · E5 · done 2026-10-07 with T-101: `readSegments` takes titles from the `#EXTINF` lines; TS-108 added
- Files: `serviceWorker/src/modules/player/m3u8.ts`
- Done when the title comes from the parser's `segment.title` or from line reading; URIs containing `?`, `+`, `(` or `[` do not change the result.
- Tests: TS-108

### T-109 Logger behind `debug`
- [x] Status · C-09 · done 2026-10-07: worker and page loggers print only with `debug` on; with it off, the worker printed nothing in L3-01 (2 loads); the content script reads `debug` from storage
- Files: `serviceWorker/src/bootstrap.ts`, `serviceWorker/src/index.ts`, `serviceWorker/src/app.controller.ts`, `serviceWorker/src/modules/**`, `platform/src/content-script.js`
- Done when:
  - no direct `console.log` remains in `serviceWorker/src` outside the logger;
  - with `debug` off, nothing is printed per segment or per request.
- Tests: TS-109

### T-110 Debug event log in the page
- [x] Status · F-17 · done 2026-10-07: `adDetected`, `backupUsed`, `segmentsReplaced` and `whitelisted` are emitted (`blankInserted` and `csaiBlocked` come with T-502 and T-301); L3-02 reads them with `debug` on and caught a midroll blocked by backups ([finding](findings/2026-10-07-l3-server-observations.md#a-midroll-on-a-fresh-profile))
- Files: `serviceWorker/src/modules/player/player.ts`, `serviceWorker/src/index.ts`
- Done when:
  - with `debug` on, the worker posts events to the page: `adDetected`, `backupUsed`, `segmentsReplaced`, `blankInserted`, `csaiBlocked`, `whitelisted`, each with channel, playerType (when relevant) and timestamp;
  - the page keeps them in `window.__purple.events`, last 500 only;
  - with `debug` off, no events are posted and `window.__purple` is not created.
- Tests: TS-110

### T-111 Inject before the player creates its workers
- [x] Status · C-11 · E1 · done 2026-10-09: Firefox: `app/bundle.js` a `MAIN` world content script at `document_start` in the MV2 manifest (Firefox 128 and later run it; the content script adds the bundle on earlier versions); on Firefox 157 through WebDriver BiDi (`e2e/firefox.py`), every player worker went through the injector in 8 of 8 direct loads, the hook at 74 to 145 ms (140 to 464 ms with the `<script src>`), the first worker at 569 to 752 ms; the userscript as a preload script 8 of 8 ([finding](findings/2026-10-09-firefox-injection.md)). 2026-10-07: Chromium and userscript done and checked (L3-01, 8 of 8 and 5 of 5 direct loads in time); on Firefox the content script adds the bundle without waiting for `storage`, live check open (the harness drives Edge only) ([finding](findings/2026-10-07-e2e-harness.md))
- Files: `platform/chromium/manifest.json`, `platform/src/content-script.js`, `platform/firefox/manifest.json`, `platform/tampermonkey/build.js`, `cli/chrome_builder.js`
- Context: on a direct channel load the player workers start at 0.45 to 0.8 s and Purple's hook at about 0.77 s, so Purple never runs in them ([finding](findings/2026-10-04-worker-injection-race.md)).
- Done when:
  - Chromium: `app/bundle.js` is a content script with `"world": "MAIN"` and `"run_at": "document_start"`; the isolated content script keeps answering `getSettings` from storage;
  - Firefox and the userscript: the earliest injection each one allows, with the result of the same check recorded in a finding;
  - L3-01 on a direct load: every player worker is created through the injector and runs Purple's code (checks of `docs/findings/probes/worker_boot_probe.py`).
- Tests: TS-111, L3-01

## Phase 2: detection

### T-201 Marker-based and per-segment detector
- [x] Status · F-02, F-03 · done 2026-10-07: `ad-detector.ts`; playlist markers read from `DATERANGE` attributes; `twitch-trigger` alone is not a marker (B-021); a `MARKED_LIVE` backup is usable; L3-01 passed in both modes
- Files: `serviceWorker/src/modules/player/ad-detector.ts` (new), `player.ts`, `m3u8.ts`
- Done when:
  - one module holds the markers from `docs/feat.md` (F-02), replacing both copies of `hasAds`;
  - it returns the class (`NONE`, `MARKED_LIVE`, `SSAI`) and the indexes of ad segments;
  - Purple's current markers (`stitched`, `Amazon`, `DCM,` in the title) still detect.
- Tests: TS-201

### T-202 `MARKED_LIVE` path
- [x] Status · F-03 · done 2026-10-07
- Files: `serviceWorker/src/modules/player/player.ts`
- Done when a `MARKED_LIVE` playlist comes back untouched, with no backup lookup and no pause/play.
- Tests: TS-202, L3-01

### T-203 Ad segments by `DATERANGE` range and non-live titles
- [x] Status · F-02, F-03 · B-035 · done 2026-10-08: in the soak recordings the three signals agree on every segment of 814 playlists; a range covers a segment when more than half of it lies inside (B-040); L3-01, L3-02 (3 runs) and L3-08 passed on the build, with no break in them ([finding](findings/2026-10-08-ad-segment-coverage.md))
- Files: `serviceWorker/src/modules/player/ad-detector.ts`, `m3u8.ts`
- Done when:
  - in a playlist with a stitched-ad marker, a segment is an ad when its title is not `live`, when a `twitch-stitched-ad` `START-DATE` + `DURATION` covers it, or when it sits under a `twitch-stream-source` value other than `live`;
  - a `twitch-maf-ad` marker over live segments stays `MARKED_LIVE`;
  - the merge takes the ad segments of the main playlist and of each backup from the detector;
  - a preroll titled `FT|…` and a midroll titled with a number go through the backup chain.
- Tests: TS-203, L3-03 (soak)

### T-204 Backups that announce their own break
- [x] Status · F-03 · B-034, B-036 · done 2026-10-08: such a backup is skipped like one with ads; the choice and the reasons are in `docs/feat.md` (F-03) and the [finding](findings/2026-10-08-ad-segment-coverage.md#decisions); same live runs as T-203
- Files: `serviceWorker/src/modules/player/ad-detector.ts`, `player.ts`
- Done when:
  - a backup with live segments under a stitched-ad marker is not delivered as clean: either the next type is tried, or the announcement is stripped and every other line kept (the choice is decided with a test and recorded in `docs/feat.md`);
  - nothing from that announcement reaches the player through the merge.
- Tests: TS-204, L3-03 (soak)

## Phase 3: CSAI blocking

### T-301 Block `edge.ads.twitch.tv` in the page
- [x] Status · F-04 · done 2026-10-07: `fetch` and XHR answered in the page while `blockCsai` (default on) holds; the content script now sends the settings as soon as storage answers, so pages without a player (the directory, B-025) get `blockCsai` and `debug` too; L3-08 passed in both modes, with the Purple-off control showing the requests
- Files: `serviceWorker/src/page/fetch-hook.ts`, `serviceWorker/src/page/xhr-hook.ts` (new)
- Done when:
  - with `blockCsai`, `fetch` and XHR to `edge.ads.twitch.tv` never leave the page and get an empty 200 response;
  - with `blockCsai` off, they pass through;
  - blocked requests are counted per type (`preroll`, `midroll`) in the logger.
- Tests: TS-301, L3-08

### T-302 DNR rule on Chromium
- [x] Status · F-04 · done 2026-10-07: permission `declarativeNetRequestWithHostAccess` (no new install warning; the rule applies to `*.twitch.tv`, already granted); Edge reports the `csai` ruleset enabled. The static rule does not follow `blockCsai`: a future toggle has to call `updateEnabledRulesets` from an extension page
- Files: `platform/chromium/manifest.json`, `platform/chromium/rules.json` (new)
- Done when the manifest declares `declarative_net_request` with a block rule for `||edge.ads.twitch.tv^` and the JSON is valid.
- Tests: TS-302

## Phase 4: backup streams

### T-401 Page GQL headers
- [x] Status · F-05 · E9 · done 2026-10-08: the page hook reads the request headers of `gql.twitch.tv/gql` calls (never their responses) and sends the known set to every worker when one changes; a `Client-Integrity` among them becomes the worker's integrity token, as does the `/integrity` answer, the newest winning. In a midroll on L3-02, Purple's 15 token requests carried `authorization`, `client-integrity`, `client-session-id`, `client-version` and `x-device-id` (names recorded, not values); L3-01 (5 runs), L3-07 and L3-08 passed. The same L3-02 run failed the T-502 check: the break's announcement passed untouched (T-202), and the player fetched the 2 ad segments its prefetch lines pointed at ([finding](findings/2026-10-08-page-gql-headers.md))
- Files: `serviceWorker/src/page/fetch-hook.ts`, `serviceWorker/src/app.controller.ts`
- Done when:
  - `X-Device-Id` (or `Device-ID`), `Client-Integrity`, `Authorization`, `Client-Version` and `Client-Session-Id` from page GQL requests reach the worker whenever they change;
  - capture through `/integrity` (E9) keeps working;
  - backup token requests send these headers.
- Tests: TS-401, L3-02 (header names on the token requests of a break)

### T-402 GQL executed in the page
- [x] Status · F-06 · done 2026-10-08: messages follow the existing convention (worker → page `{ type: "gqlRequest", id, body, headers }`, page → worker `{ funcName: "gqlResponse", value: { id, status, body } }`); the worker uses the bridge only after the page offers it (`setGqlBridge`), so a worker without Purple's page side keeps sending its own requests; the page runs them with its fetch from before Purple's hook, so the popout rewrite (F-12) does not touch backup tokens. In a midroll on L3-07 (`/channel-c`), all 13 backup token requests ran in the page (recorded from the bridge messages, header names only), each came back with a token of its own playerType, and every ad poll outside the whitelist window got a backup; L3-01 (5 runs), L3-02 (4 runs) and L3-08 passed ([server observations](findings/2026-10-08-l3-server-observations.md#gql-through-the-page))
- Files: `serviceWorker/src/page/gql-bridge.ts` (new), `serviceWorker/src/modules/twitch/twitch.service.ts`
- Done when:
  - the worker sends `{ funcName: "gqlRequest", id, body }` and gets `{ id, status, body }` back;
  - responses are matched by `id`; with no response within 5 s, the worker sends the request itself (current path).
- Tests: TS-402

### T-403 Updated hash and full-query fallback
- [x] Status · F-07 · E3 · done 2026-10-07: `platform` sent with the current hash; on twitch.tv both hashes and the full query answer every F-09 type, and only the current hash honors `platform` (B-030, `probes/token_probe.py`)
- Files: `serviceWorker/src/modules/twitch/twitch.service.ts`
- Done when:
  - default hash is `ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9`;
  - `PersistedQueryNotFound` or a missing `streamPlaybackAccessToken` triggers a retry with `playbackAccessToken_Template`;
  - the flat response shape (`{ streamPlaybackAccessToken }`) is accepted.
- Tests: TS-403

### T-404 Usher parameters
- [x] Status · F-08 · done 2026-10-08: the stream keeps the page's usher request; without one (a playlist before the usher), Purple's own parameters on the v1 path, token and sig encoded too. In a midroll on L3-02 (`/channel-j`) the 17 backup masters came from `/api/v2/` with the page's parameters, all with status 200, for every F-09 type (B-041); L3-01 (4 runs), L3-07 and L3-08 passed ([server observations](findings/2026-10-08-l3-server-observations.md#backup-masters-on-the-v2-path))
- Files: `serviceWorker/src/modules/twitch/twitch.service.ts`, `serviceWorker/src/modules/stream/stream.ts`
- Done when:
  - backups use the parameters of the original usher request (including `supported_codecs`), replacing only `token`, `sig` and `p`;
  - `token` and `sig` go through `encodeURIComponent`;
  - the API version (v1 or v2) follows the original request.
- Tests: TS-404

### T-405 PlayerType list
- [x] Status · F-09 · E3, E4 · done 2026-10-07: the chain walks F-09's list (the setting's list once C-10 is fixed, T-602); L3-01 passed in both modes; no break came up in the 3 L3-02 runs after it, so the new chain is not seen live yet
- Files: `serviceWorker/src/modules/player/player.ts`, `serviceWorker/src/modules/stream/interface/stream.enum.ts`, `setting.interface.ts`
- Done when:
  - the chain walks `backupPlayerTypes` (default in `docs/feat.md`) instead of the fixed `frontpage` → `picture-by-picture` sequence;
  - the first clean backup replaces the playlist (E4);
  - `autoplay` is only tried with `lowQualityFallback` and is requested with `platform: "android"`.
- Tests: TS-405

### T-406 Pinned type and contaminated type
- [x] Status · F-10 · done 2026-10-08: a type is contaminated when none of its servers gave a clean backup (ads or its own break announced, T-204); while skipped it gets no fetch and no token request; L3-01, L3-02 (3 runs), L3-07 and L3-08 passed, with no break in them, so pinning is not seen live yet ([finding](findings/2026-10-08-backup-type-pinning.md))
- Files: `serviceWorker/src/modules/player/player.ts`
- Done when:
  - with `pinBackupPlayerType`, the last clean type is tried first on the next break (`autoplay` is never pinned);
  - a type that returned ads is skipped for 5 s.
- Tests: TS-406

### T-407 Backup with the same codec and quality
- [x] Status · F-11 · E8 · done 2026-10-08: the target is the variant of the player's master the polled playlist belongs to (quality, resolution, codecs), or the quality the player reported when the URL is not in it; after same resolution comes the best variant of the same family, then `bestQuality()`; `backupUsed` names the backup variant's quality. L3-01 (both modes), L3-02 (3 runs), L3-07 and L3-08 passed on the build; they had prerolls on 5 loads and a midroll, handled with backups, and in each preroll the ad segments the player requested were answered blank. Which variant the backups used is not recorded in those runs (L3-01 runs without `debug`); the soak reads it from `backupUsed` ([server observations](findings/2026-10-08-l3-server-observations.md))
- Files: `serviceWorker/src/modules/stream/interface/stream.types.ts`
- Done when variant selection goes: same quality and same codec family (`avc`, `hevc`, `av1`) → same resolution with another codec → `bestQuality()`.
- Tests: TS-407

### T-408 Page token as `popout`
- [x] Status · F-12 · E10 · done 2026-10-08: only `PlaybackAccessToken` operations change (Brave's script changes any `playerType` in such a body); on twitch.tv all 13 page masters of the runs came from popout tokens and played; prerolls still came on 3 of them (B-042), and the ad segments the player requested were answered blank; L3-01 (4 runs), L3-02 (4 runs), L3-07 and L3-08 passed ([server observations](findings/2026-10-08-l3-server-observations.md#the-page-token-as-popout))
- Files: `serviceWorker/src/page/fetch-hook.ts`, `serviceWorker/src/app.controller.ts`
- Done when:
  - with `forcePopoutToken`, the `playerType` of the page's `PlaybackAccessToken` becomes `popout` (single and batched bodies);
  - requests with `picture-by-picture` are left alone, to keep E10;
  - `parent_domains` is removed from the usher URL in the worker.
- Tests: TS-408

### T-409 Backup tokens at the page's picture-by-picture request
- [x] Status · F-19 · done 2026-10-08: soak e, on and off on one channel, on alone on another; the default stays off. The blank segments, the time to the first backup and the token requests during the break matched; every stitched break in soaks d and e started with 1 to 3 polls that only announce it, answered blank whatever the tokens. The prewarmed tokens got their own pod. At a channel's first midroll the first backup was `site` 720p60 with F-19 (1 break) and the `picture-by-picture` 360p master without it (3 breaks in soak d); 4 of the 14 prewarms had a midroll after them ([finding](findings/2026-10-08-prewarm-backups.md))
- Origin: every stitched midroll in the soaks came 3 to 11 s after the page asked for a `picture-by-picture` master (B-044); Purple asks for backup tokens only at the first poll with ads, so that poll gets blank segments.
- Files: `serviceWorker/src/modules/player/player.ts`, `app.controller.ts`, `setting.interface.ts`, `platform/src/content-script.js`
- Done when:
  - with `prewarmBackups` (default off), the picture-by-picture route asks a new token and master for every backup type, at most once a minute;
  - a soak with it on and off on the same channel compares, at each midroll start: whether a clean backup was there at the first poll with ads, blank segments, token requests during the break, and whether tokens asked before the break got their own pod;
  - the default changes only on that evidence, recorded in `docs/feat.md`.
- Tests: TS-409, soak

### T-410 Prewarm only the types without a master
- [x] Status · F-19 · done 2026-10-08: the picture-by-picture route asks tokens only for the backup types with no stored master (TS-409). Soak f moved to another channel after each stitched midroll: at a channel's first midroll the first backup was `site` 720p with `prewarmBackups` (7 of 7 in soaks e and f) and the 360p `picture-by-picture` master without it (6 of 6 in soaks d and f), with the same blank segments; `prewarmBackups` is on by default ([finding](findings/2026-10-08-prewarm-backups.md#soak-f))
- Origin: F-19 only changed the start of a channel's first midroll, when no backup type but `picture-by-picture` has a master (T-409); at every later page request it asks 7 tokens for types that already have one.
- Files: `serviceWorker/src/modules/player/player.ts`
- Done when:
  - with `prewarmBackups`, the picture-by-picture route asks tokens only for the backup types with no stored master;
  - soaks on several channels compare the first backup at each channel's first midroll with it on and off;
  - the default changes only on that evidence, recorded in `docs/feat.md`.
- Tests: TS-409, soak

## Phase 5: playlist assembly

### T-501 Merge with time tolerance
- [x] Status · F-13 · E5 · done 2026-10-08: the nearest backup segment within half the ad segment's duration (2 s when the duration is unknown), backups tried in order; the backup's `EXT-X-MAP` line goes before the segment's `#EXTINF` and the main one comes back before the next main segment or the prefetch lines after the last one; a backup with `EXT-X-MAP` is not used in a playlist without one, nor the other way round. L3-01 (5 runs), L3-02 (4 runs), L3-07 and L3-08 passed; a preroll in L3-02 was handled with backups (`autoplay` on 21 polls, `site` on 7) and blank segments, with no merge, so the tolerance and the `EXT-X-MAP` switch are not seen live yet ([server observations](findings/2026-10-08-l3-server-observations.md#a-preroll-on-the-t-501-build))
- Files: `serviceWorker/src/modules/player/m3u8.ts`
- Done when:
  - a backup segment matches an ad segment when their `PROGRAM-DATE-TIME` differ by less than half the segment duration;
  - when a segment from another fMP4 source is inserted, that source's `EXT-X-MAP` goes before it and the main one is restored after;
  - `EXT-X-MEDIA-SEQUENCE` and the main playlist's segment count do not change.
- Tests: TS-501

### T-502 Blank segment as last resort
- [x] Status · F-14 · done 2026-10-08: as in Brave's script, the ad segments keep their lines and the worker answers their URIs with `BLANK_MP4`, an fMP4 init segment without samples; the first poll of a break, before any backup is ready, is blanked too. L3-01, L3-02 (3 runs), L3-07 and L3-08 passed; in a preroll on L3-01 (userscript) the first poll's ad segment the player requested was answered in the worker, none reached the network, and clean backups followed. A midroll on L3-02 then showed the announced break's prefetch lines reaching the network; they now go and are answered blank too ([finding](findings/2026-10-08-blank-segments.md))
- Files: `serviceWorker/src/modules/player/m3u8.ts`, `serviceWorker/src/modules/player/blank-segment.ts` (new), `player.ts`, `app.controller.ts`
- Done when:
  - with `stripFallback`, every ad segment left after the merge gets the blank segment when the player requests it, and the request does not reach Twitch; the playlist keeps the segment's lines, so numbering and durations stay. The wording before 2026-10-08 asked for "a blank segment with the same duration" and "no ad URI in the output"; Brave's script, the reference, keeps the URIs and answers them in the worker with a blank file that has no duration ([finding](findings/2026-10-08-blank-segments.md));
  - `EXT-X-PART`, `EXT-X-TWITCH-PREFETCH` and `EXT-X-PRELOAD-HINT` lines pointing to ads are removed, and their URIs answered blank too;
  - no ad media is fetched from Twitch for the segments left;
  - `blankInserted` (F-17) counts the ad segments blanked for the first time.
- Tests: TS-502

## Phase 6: player control and settings

### T-601 Ad break state machine
- [x] Status · F-15 · E6 · done 2026-10-08: `ad-break.ts` holds the state (`idle`, `ad`, `recovering`, 10 s of clean polls back to `idle`) and gives the same pause/play as before; with `reloadAfterAd` (default off) the end of a break posts `reload`, once per break and at most once every 30 s. The page runs a soft `setSrc` on Twitch's player state, found in the React tree as Brave's script does (`page/player-reload.ts`), and answers `reloadResult`; without a player state the worker pauses and plays. L3-11 (new, `reloadAfterAd` on): 6 of 6 passed, 2 prerolls ended with a reload the page did, one of which brought a new preroll (B-045, [finding](findings/2026-10-08-ad-break-reload.md)). With the defaults: L3-01 (both modes), L3-02 (3 runs; 2 joined a running midroll, handled with backups, no ad overlay, no backup poll with ad segments; a first attempt stopped at launch when the fresh profile had not enabled the unpacked build within 20 s), L3-07 and L3-08 (both modes) passed
- Files: `serviceWorker/src/modules/player/ad-break.ts` (new), `player.ts`, `index.ts`, `page/player-reload.ts` (new), `app.controller.ts`, `platform/src/content-script.js`, `e2e/scenarios/l3_11.py` (new)
- Done when:
  - states `idle` → `ad` → `recovering` → `idle`, with pause/play (E6) on transitions as today;
  - with `reloadAfterAd`, one reload at the end of the break, at most one every 30 s;
  - the reload mechanism is chosen in this task and written down in `docs/architecture.md`.
- Tests: TS-601, L3-11

### T-602 Settings without reload
- [x] Status · F-16 · E7 · C-10 · done 2026-10-08: the controller passes `value` to the player; the content script listens to `storage.onChanged` and also sends `backupPlayerTypes` and `lowQualityFallback`; L3-07 passed on the T-602 build and failed on the build before it (the control); L3-01, L3-02 (3 runs) and L3-08 passed ([finding](findings/2026-10-08-settings-without-reload.md))
- Files: `platform/src/content-script.js`, `serviceWorker/src/index.ts`, `serviceWorker/src/app.controller.ts`
- Done when:
  - `Player.setting` holds the `value` of the `setSettings` message, so `isWhitelist()` sees the list (C-10; starts with a failing test, see `docs/findings/2026-10-03-worker-unit-tests.md`);
  - a `storage` change (`onChanged`) reaches every live worker and the whitelist applies on the next playlist.
- Tests: TS-602, L3-07

### T-603 Channel in the popup
- [x] Status · E7 · done 2026-10-08: `channelFromUrl` in `popup.js` reads the channel from `www.twitch.tv/<channel>`, `m.twitch.tv/<channel>` and `www.twitch.tv/popout/<channel>/...`, query strings and later path parts left out, in lower case as the worker reads it from the usher path (a channel opened as `/SomeChannel` was stored as `SomeChannel` and never matched); any other URL leaves the button off ("Waiting for channel"). TS-603 covers it (the popup has no level 3 scenario of its own); L3-07, which runs `popup.js` in the popup page it opens to change the storage (no channel there), and L3-01 (both modes) passed on the build
- Files: `platform/src/common/js/popup.js`
- Done when the channel is read from `www.twitch.tv/<channel>`, `m.twitch.tv/<channel>` and `www.twitch.tv/popout/<channel>/...`.
- Tests: TS-603

### T-604 Pause length at the break edges
- [x] Status · F-18 · E6 · done 2026-10-08: `pausePlayDelayMs` sets the wait (a number from 0 up, else 1500); with 0, `pause` and both `play` go in the same turn. L3-12 (new): 15 of 16 runs passed (the other stopped at launch, before Purple ran); at 0 ms two break ends during playback took 188 and 756 ms from the `<video>` `pause` to `playing`, at 1500 ms two midroll starts took 1687 and 2066 ms. Soak d (two hours, three sessions, 0 and 1500 ms on the same channel): at 0 ms the 12 edges of six midrolls took 0.67 to 1.05 s, at 1500 ms the two of the same midroll 2.62 and 1.74 s, no ad overlay or ad media in any; the default is 0 since then ([finding](findings/2026-10-08-pause-length.md))
- Origin: in the soaks the video stopped 3 to 4 s per break, the two pause/play pairs of E6 at its edges, 1.6 to 1.7 s each, of which 1.5 s is the wait between `pause` and `play` ([midroll soak](findings/2026-10-08-midroll-soak.md#video-at-the-break-edges)). The wait went from 500 ms to 1500 ms in 2024 (`10128a5`) with no reason recorded; Brave's script calls `play` right after `pause`.
- Files: `serviceWorker/src/modules/player/player.ts`, `setting.interface.ts`, `platform/src/content-script.js`, `e2e/scenarios/l3_12.py` (new)
- Done when:
  - the wait between `pause` and `play` comes from `pausePlayDelayMs` (default 1500, E6 as before); with 0, `play` is posted right after `pause`;
  - L3-12 measures each break edge (the worker's `pause`, the `<video>` `pause` and `playing`, `currentTime` after it) for the value set in storage;
  - a finding compares 0 and 1500 on live breaks; the default changes only on that evidence, recorded in `docs/feat.md`.
- Tests: TS-604, L3-12

### T-605 A badge on the icon while an ad is blocked
- [x] Status · F-30 · done 2026-11-21: the worker's player posts `adState` when its main playlist enters or leaves a break Purple blocks, the page tells the content script when any of its workers is blocking, and a background script (`app/background.js`: the MV3 service worker on Chromium, an MV2 event page on Firefox) shows `AD` on that tab's icon. The popup has the switch (`adBadge`, default on). Brave 156, logged out, the unpacked build, one channel load with a preroll: the badge `AD` from 2.1 s to 62.3 s after the load, 60 s, and none on a load without a break (`ad_badge_probe.py`). On Firefox the badge was not read by a test: BiDi does not open `moz-extension://` pages.
- Origin: the maintainer, 2026-11-21: a notification on the icon when an ad is being blocked.
- Files: `serviceWorker/src/modules/player/player.ts`, `serviceWorker/src/page/ad-state.ts` (new), `serviceWorker/src/index.ts`, `platform/src/content-script.js`, `platform/src/app/background.js`, `platform/chromium/manifest.json`, `platform/firefox/manifest.json`, `platform/src/common/html/popup.html`, `platform/src/common/js/popup.js`
- Done when:
  - the icon of a tab shows a badge while Purple blocks an ad there and none after the break, with any setting but `adBadge` false;
  - no permission is added to either manifest;
  - a failure on the way (the extension reloaded under the page) changes nothing in the page.
- Tests: TS-605, `ad_badge_probe.py`

### T-606 Diagnostic events in the worker and the page
- [~] Status · F-31 · level 1 done 2026-11-21, not yet run in a browser: the worker posts its events while `diagnostics` is not false (`debug` still alone gates `window.__purple.events`) and adds `channelLoaded`, `adPassed` and `error`; `page/diagnostics.ts` turns them, the `adState` changes (now with the break's `kind`), Purple's own pause, play and reload, the largest `<video>` and its SourceBuffers, Twitch's ad UI and error overlay into the entries of the contract below and posts them to the window as `{ type: "purpleDiag", entries }`. The usher route now catches an exception and gives the player Twitch's master (rule 5). Whether Twitch builds its MediaSource in the page, which fills the stall's `track` and the `codec`, is checked at level 2 or 3. 2026-11-21, after the maintainer's first export on Firefox (`player=<id>`, no codec): the player build is kept to the first 12 characters of the hash, a video not found by its URL takes the newest open MediaSource with SourceBuffers, and eight more signals were added (backup tries and the time to the first clean playlist, failed requests, the audio and video gap, the roll and announced length, quality, the token's ad flags, other scripts replacing the page's hooks, hidden-tab stalls; F-31). New file: `modules/player/break-info.ts`.
- Origin: the maintainer, 2026-11-21: a log per channel, kept 7 days, of audio and video stalls, ad breaks, ads blocked and not blocked, the player version and the video decode, exported from the popup for a bug report.
- Files: `serviceWorker/src/scope.ts`, `bootstrap.ts`, `app.controller.ts`, `index.ts`, `modules/player/player.ts`, `modules/player/m3u8.ts`, `modules/player/setting.interface.ts`, `page/buffer-removal.ts`, `page/diagnostics.ts` (new)
- Done when:
  - entries `load`, `breakStart`, `breakEnd` (result `blocked` or `passed`), `adPassed` (`via` segments or ui), `stall` (track `video`, `audio`, `both` or `unknown`), `restart`, `decode`, `playerError` and `error` reach the window with `diagnostics` on, and nothing with it off;
  - no URL, host, token, id or Twitch text in any value; an exception is written by its name only;
  - no ad entry on a whitelisted channel;
  - a hook or watcher that throws changes nothing in the player;
  - a level 2 scenario (L2-16) sees one `stall` entry per stall the recorder sees, and `adPassed` for ad segments the player fetched with `stripFallback` off.
- Tests: TS-606, L2-16

### T-607 The log's store, 7 days per channel
- [~] Status · F-31 · level 1 done 2026-11-21, not yet run in a browser: the content script relays `purpleDiag` to the background script (shape check, buffer of 500, sent every 30 s, at once for an error entry and on `pagehide`); the background script checks each entry against the contract, scrubs URLs, hosts, token-like runs, UUIDs and IP addresses from strings and stores it in IndexedDB (`purple-diagnostics`), none from incognito tabs; entries older than 7 days are pruned on browser start, on install or update and at most once an hour on add; a channel keeps at most 4000 entries. Chromium's service worker loads `app/diagnostics.js` with `importScripts`, Firefox lists it before `app/background.js`.
- Origin: as T-606.
- Files: `platform/src/content-script.js`, `platform/src/app/background.js`, `platform/src/app/diagnostics.js` (new), `platform/firefox/manifest.json`, `package.json` (`fake-indexeddb` 6.2.8, Apache-2.0, for the tests)
- Done when:
  - the store keeps only entries that fit the contract, from tabs that are not incognito;
  - 7 days and 4000 entries per channel, the oldest going first;
  - no permission is added to either manifest;
  - a store that cannot be opened leaves the badge working and records nothing.
- Tests: TS-607

### T-608 The log export and the bug-report form
- [~] Status · F-31 · level 1 done 2026-11-21; the download is to be checked by hand on Firefox and on Chromium: the popup shows today's figures for the channel (breaks, blocked, got through, stalls); its "Report a bug" opens the report view, where "Download the log and open the report" appears only after the warning is accepted and a channel chosen, and "Report without a log" opens the bug-report form alone; there is no separate export entry (the maintainer, 2026-11-21). The button opens `common/html/export.html?report=1#<channel>` in a tab (Firefox closes the popup when the save dialog opens), which builds the `.txt` with `PurpleDiagFormat` (header: Purple version and store, browser, system, Twitch player build, channel, time range and time zone, the settings changed from their defaults with the whitelist as its size and the proxy URL as `set`), shows it, saves it once and opens the bug-report form with the channel, version and browser filled in (without `?report=1` it only links to it). The form has a `log` field that takes the file.
- Origin: as T-606.
- Files: `platform/src/common/html/popup.html`, `platform/src/common/js/popup.js`, `platform/src/common/html/export.html` (new), `platform/src/common/js/export.js` (new), `platform/src/common/js/env.js` (new: the browser's name and the bug-report form's address, shared by both), `platform/src/common/css/export.css` (new), `platform/src/common/js/diag-format.js` (new), `.github/ISSUE_TEMPLATE/bug-report.yml`
- Done when:
  - no download without the warning accepted and a channel chosen;
  - the file holds nothing the store did not keep, scrubbed again when written;
  - the bug-report form takes the file (a textarea without `render`);
  - the download works on Firefox and on Chromium with "ask where to save" on (by hand).
- Tests: TS-608

### T-609 Rate button
- [x] Status · F-32 · done 2026-11-21: the popup's "Rate Purple" opens Purple's Firefox Add-ons page on Firefox and its Chrome Web Store reviews on Chromium browsers.
- Origin: the maintainer, 2026-11-21: a button that opens the store to give stars.
- Files: `platform/src/common/html/popup.html`, `platform/src/common/js/popup.js`
- Done when the button opens the store of the browser Purple runs in (Edge, Brave and Opera: the Chrome Web Store).
- Tests: TS-609

### T-610 The popup's new layout
- [x] Status · done 2026-11-21: the popup follows the ad-blocker popup standard (`PRODUCT.md`; direction in `.impeccable/surfaces/`): a top bar with the logo and the version, a large power button for the channel with its status line, today's figures, the badge switch, "Rate Purple" and "Report a bug" (the channel's log, then the bug-report form, T-608); the donation link and the motto are gone (the maintainer's decision). A twitch.tv page that is not a channel (home, directory, settings, `/videos/…`) shows everything but the channel's switch; outside twitch.tv the popup is one page with "Go to Twitch". `www.twitch.tv/moderator/<channel>` counts as that channel. Text from `_locales` (English, Brazilian Portuguese) through `common/js/i18n.js`, `default_locale` `en` in both manifests. The proxy fields the old popup kept hidden (no button opened them) are gone; `toggleProxy` and `proxyUrl` are still sent to the page. Checked on renders of each state in both languages (headless Firefox, the extension's APIs stubbed).
- Origin: the maintainer, 2026-11-21: a new look for the popup; outside Twitch only "Go to Twitch"; "Report a bug" in the place of the donation link, and no motto.
- Files: `platform/src/common/html/popup.html`, `platform/src/common/css/popup.css` (new; `basic.css`, `toggle.css` and the empty `img/power-off.svg` removed), `platform/src/common/js/popup.js`, `platform/src/common/js/i18n.js` (new), `platform/src/_locales/en/messages.json`, `platform/src/_locales/pt_BR/messages.json` (new), `platform/chromium/manifest.json`, `platform/firefox/manifest.json`
- Done when:
  - each state shows what it should and nothing else, in both languages;
  - every key in the markup and the scripts exists in both locales, with the same placeholders;
  - nothing in the popup is loaded from the network.
- Tests: TS-610

## Phase 7: build and release

### T-701 Single Bun build
- [x] Status · E11 · done 2026-10-08: `build` runs `bun serviceWorker/build.ts`, `bun cli/build.ts` and the userscript build; `dev` passes `dev` to the worker build (sourcemaps) and writes the unpacked builds; `ts-node`, the `bun` package and the `preinstall` hook (with `cli/preinstall.js`) are gone, and `bun run test` runs Bun 1.4.1. Zips are `dist/purple-adblock-<version>-<platform>.zip`; the unpacked builds moved to `dist/purple-adblock-<platform>` (e2e, `docs/tests.md` and two probes follow). The builders take the output folder and the worker bundle and resolve once the zip is written; the userscript takes its `@version` from `package.json` (a direct `bun platform/tampermonkey/build.js` wrote `undefined`). `lint` lints `serviceWorker/src`, `platform/src` and `cli`. `bun run build` checked by hand: worker bundle, both zips (17 entries each, no spec file, manifest 2.6.7) and the userscript. L3-01 (both modes) and L3-07 passed on the unpacked build at the new path; a first L3-01 attempt froze on the channel page (the renderer idle and answering no CDP call for 7 min) and was stopped. Fixed 2026-10-10: the zips took only the manifest from `platform/<platform>`, which the unpacked build copies whole, so the 2.7.0 Chromium zip lacked `rules.json` (T-302) and failed the Chrome Web Store's install test on Linux; the zips now carry the platform folder
- Files: `package.json`, `serviceWorker/build.ts`, `cli/*.js`, `cli/preinstall.js`, `platform/tampermonkey/build.js`
- Done when:
  - every script runs on Bun: `build` calls `bun serviceWorker/build.ts`; `ts-node` and the `bun` npm package leave `package.json` (the package pins `^1.4.1` until then, so `bun run` scripts do not fall back to Bun 1.1.20; see `docs/findings/2026-10-03-bun-test.md`);
  - the `preinstall` hook (recursive `npm install`) is removed;
  - `bun run build` produces the worker, both zips and the userscript;
  - `dev` reaches the worker build (sourcemaps);
  - zip names carry the version (`purple-adblock-<version>-chromium.zip`) instead of the repeated package name;
  - the `lint` script has a path.
- Tests: TS-701

### T-702 Release workflows
- [x] Status · E11 · done 2026-10-08: `release.yml` runs on a push to `main` and publishes the `package.json` version (tag and title) with `LICENSE`, both zips and the userscript; `pre-release.yml` runs on a pushed tag with a hyphen (`2.7.0-beta.1`) and publishes a pre-release of that tag (it ran on pushes to `develop` before). Both: `actions/checkout@v4`, `oven-sh/setup-bun@v2` (Bun 1.4.1), `bun install --frozen-lockfile`, `bun run build`, `softprops/action-gh-release@v2` in place of the archived `marvinpinto/action-automatic-releases`, `permissions: contents: write`; no `pull_request`, no `workflow_dispatch`, no test step. Not run on GitHub: nothing was pushed. Both removed on 2026-10-10, the maintainer's decision: releases are made on this machine (CONTRIBUTING.md, Releases), and a workflow added later still runs no tests (TS-003)
- Files: `.github/workflows/release.yml`, `.github/workflows/pre-release.yml`
- Done when:
  - workflows use `oven-sh/setup-bun` and Bun commands only;
  - no workflow runs on `pull_request` and none runs tests: tests run locally (T-003), Actions minutes are limited;
  - releases only on push to `main` or on a tag;
  - `actions/checkout` v4; `marvinpinto/action-automatic-releases` (archived) is replaced by a maintained action.
- Tests: TS-702

### T-703 Signed releases for Firefox and Chrome
- [ ] Status · E11 · code done 2026-10-10; Firefox 2.7.0 listed and signed on 2026-10-10, Chrome 2.7.0 submitted on 2026-10-10 and pending review: `cli/publish.ts` signs the Firefox build with `web-ext` 10.7.0 (run by Bun) on addons.mozilla.org, `listed` for a release (submitted for review, no wait) and `unlisted` for a pre-release (the signed `.xpi` in `dist/`), with the repository's source (`git archive`) as AMO asks for minified code; and sends the Chromium zip to the Chrome Web Store API v2 (upload, `fetchStatus` while processing, `publish` for review), with a service account or an OAuth refresh token. `release.yml` runs both after the GitHub release, only on the first push of a version (no tag for it yet) and only when the store's secrets are set; `pre-release.yml` signs the Firefox build of a `<version>-<label>.<n>` tag as `<version>.<n>` and attaches the `.xpi`. With `--wait`, a listed submission waits up to 15 minutes for AMO's approval and keeps the signed `.xpi` in `dist/`, to attach it to a GitHub release. The Firefox manifest has the AMO add-on ID and declares no data collection: `web-ext lint` 0 errors, 0 warnings (2 warnings before). Package version 2.7.0. `sign-addon` (unused, deprecated) left the dependencies. Dry runs (`--dry-run`) of both pass. 2.7.0 went to addons.mozilla.org from a local `.env` with `--channel listed --wait`: validated, source attached, approved and signed within the 15 minutes; the signed `.xpi` is attached to the GitHub release 2.7.0. Chrome 2.7.0, with a service account: the store first refused to submit it (`INVALID_ITEM_METADATA`) until the Developer Dashboard had a justification for the new `declarativeNetRequestWithHostAccess` permission (Privacy practices), then because the zip did not install (`INVALID_PACKAGE_DOES_NOT_INSTALL_IN_CHROME`, `rules.json` missing, fixed in T-701); the fixed zip went to review and replaced the release's. A refused call now names the store's message, reasons and violations. The signed Firefox build is `purple-adblock-<version>-firefox-signed.xpi`, apart from the unsigned zips
- Origin: the maintainer, 2026-10-10: signed Firefox and Chrome versions for the 2.7.0 release; Firefox listed for releases and unlisted for pre-releases, Chrome uploaded and published through the API.
- Files: `cli/publish.ts`, `platform/firefox/manifest.json`, `package.json`
- Done when: a release reaches addons.mozilla.org and the Chrome Web Store through `cli/publish.ts`, and its GitHub release has the signed Firefox build. The workflows that ran these steps were removed on 2026-10-10 (T-702).
- Tests: TS-703

### T-704 Credits and notices for TwitchAdSolutions
- [x] Status · E11 · done 2026-10-10: `THIRD-PARTY-NOTICES.md` credits pixeltris/TwitchAdSolutions (the original project) and ryanbr/TwitchAdSolutions (its maintained fork, the script's source at commit `74f1248`), lists the files with their code and carries their MIT notice; it goes with `LICENSE` into both zips and the unpacked builds, and the userscript carries the MIT notice after its header. The headers of `blank-segment.ts` and `player-reload.ts` name both repositories; README has a Credits section. The two files carry the MIT notice only: Brave's copy, in an MPL-2.0 repository, is ryanbr's file without its first line, and the copied parts are the same bytes. The npm packages in the bundle are listed too, with their license texts: `m3u8-parser` 7.1.0 (Apache-2.0) and what its ES build imports, `@videojs/vhs-utils` 3.0.5, `global` 4.4.0 and `@babel/runtime` 7.24.8 (MIT); the userscript's notice names them
- Origin: the maintainer, 2026-10-10: the rights of pixeltris/TwitchAdSolutions and ryanbr/TwitchAdSolutions in the project. The minified bundle in the packages had lost the MIT notice of the copied code.
- Files: `THIRD-PARTY-NOTICES.md`, `cli/files.js`, `cli/chrome_builder.js`, `cli/firefox_builder.js`, `platform/tampermonkey/build.js`
- Tests: TS-704

### T-705 Repository housekeeping
- [x] Status · done 2026-10-10: the popup's status texts are "Purple on: ", "Purple off: " and "Open a Twitch channel"; the issue templates are GitHub issue forms (a bug report and an idea) and the pull request template follows CONTRIBUTING.md; `.gitignore` lists what the project installs and generates (the same paths ignored before and after), `.gitattributes` uses `lf`/`crlf` macros (the same attributes on every tracked file); `FUNDING.yml`, the README header and the `package.json` fields (`repository`, `bugs`, `homepage`) are rewritten. The ESLint config named plugins that were never installed, so `lint` failed: it, `eslint`, `lint-staged` and the `pre-commit` key left. Prettier ran nowhere (36 files did not follow it, not in `check` or the hook) and left too; the style follows the surrounding code. `.editorconfig`, which no tool of the project read, left. `.env.sample` lists the variables of `cli/publish.ts`. `m3u8-parser` is the only dependency; Vite moved to `devDependencies`, next to `terser`, which Vite's `minify: 'terser'` needs and which came before only through `terser-webpack-plugin`; that plugin, `ts-loader`, `concurrently` and `dotenv`, imported by nothing, left (the worker bundle is byte-identical). Ads that got through are reported as comments on the pinned issue #111: the issue chooser links to it (`config.yml`), and the bug report form, now "Player stopped or other bug", names it first; CONTRIBUTING and README point to it
- Origin: the maintainer, 2026-10-10.
- Tests: TS-701 (no ESLint or Prettier; the dependency lists), `platform/test/common/js/popup.spec.ts` (the status texts), `serviceWorker/test/repo/local-checks.spec.ts` (the issue forms)

### T-706 Apache License 2.0
- [x] Status · done 2026-10-10: Purple is licensed under the Apache License 2.0 from 2.7.0 (GPL-3.0 before). `LICENSE` has the license text, `NOTICE` Purple's copyright and the TwitchAdSolutions credit, `package.json` says `Apache-2.0`. Both files go with `THIRD-PARTY-NOTICES.md` into every package; the userscript has `@license Apache-2.0` and the notices after its header. Each addons.mozilla.org submission sends the license (AMO's slug `Apache-2.0`, from `package.json`) and the build steps for its reviewers (`--amo-metadata`). README, `THIRD-PARTY-NOTICES.md`, `docs/research.md` and CONTRIBUTING (contributions under the license's section 5) follow it
- Origin: the maintainer, 2026-10-10.
- Files: `LICENSE`, `NOTICE`, `package.json`, `cli/files.js`, `cli/publish.ts`, `platform/tampermonkey/build.js`
- Tests: TS-706

### T-707 Store listing
- [ ] Status · E11 · Firefox done 2026-10-10: the addons.mozilla.org summary and description (en-US, pt-BR), which still described a proxy Purple no longer uses, are the texts of `docs/store-listing.md`, sent through the add-on edit API with the `AMO_JWT_*` key. AMO renders Markdown in a description and shows HTML tags as text: a first HTML version showed its tags until the Markdown one replaced it. Chrome Web Store description done 2026-11-20: the en-US text of `docs/store-listing.md`, as plain text, replaced the one that described a proxy, through the Developer Dashboard (Store listing, Save draft, Submit for review, published automatically after review; status "Pending review"). Chrome Web Store summary pending, with the next release: the en-US summary in the `description` of `platform/chromium/manifest.json` (the store reads it from a new version)
- Origin: the maintainer, 2026-10-10: a new store description, on Firefox now and on Chrome with the next release.
- Files: `docs/store-listing.md`, `platform/chromium/manifest.json`
- Done when: the Chrome Web Store shows the summary and the description of `docs/store-listing.md`.
- Tests: TS-707

### T-708 No encoded data in the bundle
- [ ] Status · E11 · code done 2026-12-28, the Chrome Web Store's review pending: the store refused 2.11.0 for obfuscated code, naming an `atob(...)` in `app/bundle.js` (addons.mozilla.org had approved the same version on 2026-12-26). The bundle had two: the blank segment (F-14), a base64 string, and the decoder `m3u8-parser` carries for the Widevine PSSH of an `EXT-X-KEY`. The blank segment is now written in the code box by box, the same 1137 bytes; the parser's decoder is replaced in the build by a function that decodes nothing, as Purple reads no key
- Origin: the Chrome Web Store's rejection of 2.11.0, 2026-12-28.
- Files: `serviceWorker/src/modules/player/blank-segment.ts`, `serviceWorker/src/modules/stream/no-pssh.ts` (new), `serviceWorker/build.ts`
- Done when:
  - `app/bundle.js` decodes no base64, evaluates no text as code and holds no long encoded string;
  - the blank segment is byte for byte the one before;
  - the Chrome Web Store accepts a version with it.
- Tests: TS-708, TS-502

## Phase 8: investigations

Odd behaviors seen in the runs. Each task ends with its cause in a finding (and in `docs/server/` when it is the server's), and a fix task when Purple causes it.

### T-801 Second picture-by-picture request at each midroll
- [x] Status · C-13 · done 2026-10-08: since C-12, E6 pause/play went to the picture-by-picture player the page creates in the main player's worker (B-051); that player asked for a new master 0.2 to 0.4 s later (13 of 13 in soaks e and f). Now the first player the page creates in a worker keeps pause/play until the page deletes it. Soak g on the fix: at the `/channel-h` midroll pause/play went to player 1, no picture-by-picture request followed, and the page deleted player 2 41 s after creating it ([finding](findings/2026-10-08-pbyp-player-pause.md))
- Origin: in soaks e and f a second picture-by-picture request came 8 to 11 s after each request a midroll followed; soak d had none ([prewarm backups](findings/2026-10-08-prewarm-backups.md#picture-by-picture-requests)).
- Files: `serviceWorker/src/index.ts`, `e2e/recorder.js`
- Done when:
  - a player created later in the same worker does not take pause/play; after the first player's `delete`, the next one created does;
  - a soak with midrolls shows pause/play to player 1 at the edges and no picture-by-picture request right after them.
- Tests: TS-801, soak

### T-802 A midroll starts on the 360p picture-by-picture master
- [x] Status · F-10 · done 2026-10-08: on 8 pairs of breaks on one load the next break started on the type the previous one ended on (8 of 8); 2 ended on `picture-by-picture` and the next midroll stayed 24 s and 5 s on its 360p master. F-10 now pins neither `autoplay` nor `picture-by-picture` ([finding](findings/2026-10-08-backup-quality-at-break-start.md))
- Origin: the 17:27 break on `/channel-d` ended on `picture-by-picture`, pinned (F-10), and the 17:37:52 midroll started on its 360p master, then moved to `site` 720p60 after 5 s; soak d's 10:49:00 break also started on it ([prewarm backups](findings/2026-10-08-prewarm-backups.md#first-backup)).
- Check: how often a break ends pinned to `picture-by-picture` in soaks d to f, and whether the 720p types were clean again when the next break started.
- Done when: the count and a decision are in a finding; a fix task (for example, not pinning `picture-by-picture` while another type gave a clean backup in the same break) if the behavior changes.
- Tests: probe over the soak recordings; TS for any change

### T-803 First backup at 160p in a midroll right after the page opened
- [x] Status · F-11 · done 2026-10-08: no change. T-407 follows the variant the player polls; 5 and 12 s after the page opened the player was still on its 160p variant, and the backups moved to 720p60 with it 6 to 7 s later. Two other breaks that early started on 720p ([finding](findings/2026-10-08-backup-quality-at-break-start.md))
- Origin: soak e 15:15:45 on `/channel-a` (`site` 160p30, 6 blank segments) and soak f 18:30:38 on `/channel-k` (`site` 160p, 6 blank segments), taken at first for breaks running at the load; the other early breaks started on 720p ([prewarm backups](findings/2026-10-08-prewarm-backups.md#soak-f)).
- Check: the variant target (T-407) before the player reports a quality, the `setQuality` messages at the load, and the main variant then.
- Done when: the cause is in a finding; a fix task if Purple picks the lowest variant without a reason.
- Tests: probe over the soak recordings; TS for any change

### T-804 The video waits 8 s inside a break after a backup behind the main playlist
- [x] Status · B-048 · done 2026-10-08: not reproduced. At level 2 (L2-09, `sim/` with backups 3 and 5 segments behind, 6 runs) the video never stood still; in soaks d to g it was the only stall of 7 s or more among 21 midrolls later in a load. The other long stalls came in breaks in the first 12 s after the page opened (T-810) ([finding](findings/2026-10-08-backup-behind.md))
- Corrected 2026-10-09 (T-815): those level 2 runs used a `sim/` release binary built before `lag` existed, so no backup was behind. With `sim/` rebuilt, L2-09 reproduces the wait: E6 off, the video stood still 3 s (3 of 3); E6 on, 0 s (3 of 3). Soak d's 8 s came at a switch between two backups, where E6 does not run ([E6 at midrolls](findings/2026-10-08-e6-at-midrolls.md)); its fix goes with T-809.
- Origin: soak d 09:44:54, 9 s into the break the `<video>` waited 8.1 s; just before, the first backup playlist had a `MEDIA-SEQUENCE` one below the main playlist's last poll ([pause length](findings/2026-10-08-pause-length.md#soak-d)).
- Check: a level 2 scenario on `sim/` with a backup 1 to 5 segments behind at the break start.
- Done when: reproduced or ruled out at level 2, with the cause in a finding; a fix task if Purple causes it.
- Tests: L2 scenario

### T-805 Player at readyState 0 with Purple in the worker
- [x] Status · Q-014 · done 2026-10-08: not reproduced. The 58 soak loads of 2026-10-07 and 08 (54 with Purple) all reached `readyState` 4 ([`readystate_probe.py`](findings/probes/readystate_probe.py)); the cause found on 2026-10-07, an ad playlist throwing because usher v2 was not routed, was fixed by T-103
- Origin: 1 of 3 loads on 2.6.7 and on the T-001 build stayed at `readyState` 0 ([worker injection race](findings/2026-10-04-worker-injection-race.md)).
- Check: the level 3 and soak runs since 2026-10-07 for a load whose `<video>` never left `readyState` 0, with the worker console and the playlists of such a run.
- Done when: seen again with a cause, or not seen in the runs since and Q-014 closed as not reproduced.
- Tests: probe over the recordings

### T-806 Player stall on rewritten playlists on fresh profiles only
- [x] Status · C-01 · done 2026-10-08: the channel, not the profile. The build before T-101 regenerated playlists without `EXT-X-MAP`; on the fMP4 channel the fresh profiles opened, 18 of 18 loads without ads stalled (plain, Strict, device config unreachable), and on the MPEG-TS channel the dedicated profile opened, 6 of 6 played. Since T-101 `EXT-X-MAP` stays ([finding](findings/2026-10-08-rewritten-playlist-stall.md))
- Origin: on 2026-10-07, loads on fresh profiles stalled on rewritten playlists without ad markers, and the same loads played on the dedicated profile; the difference was not found ([backups and rewritten playlists](findings/2026-10-07-backups-and-rewritten-playlists.md#player-stall)). Since then, playlists without ads pass untouched (C-01), and the dedicated profile was found on Strict tracking prevention (Balanced since 2026-10-08).
- Check: the 2026-10-07 case (rewritten playlists without ads) on a fresh profile and on the dedicated profile, at level 2 on `sim/`.
- Done when: the difference is explained, or the stall does not reproduce.
- Tests: L2 scenario

### T-807 Backups with ad segments in a break running at the channel load
- [x] Status · B-036 · done 2026-10-08: a backup token asked during a preroll, or when the page joins a running break, gets a preroll of its own (B-052): in the level 3 runs since T-401, backups had ad segments in 17 of 17 preroll loads (326 of 603 backup polls) and in 2 of 7 midroll loads (11 of 175). Purple drops those backups and blanks the ad segments left; no ad media reached the player. Per-type data is not recorded ([finding](findings/2026-10-08-backups-in-prerolls.md))
- Origin: soak f 17:47:52 on `/channel-f`: the 5 backup playlists with a break had ad segments, while in midrolls no backup playlist had any since T-401 (B-036) ([prewarm backups](findings/2026-10-08-prewarm-backups.md#soak-f)).
- Check: backup playlists with ad segments in every break at a load across the soaks, by backup type and token age.
- Done when: the rule is in `docs/server/`; a fix task if a backup type or a token timing avoids it.
- Tests: probe over the soak recordings

### T-809 Still video at midroll edges with E6 on the main player
- [x] Status · E6 · F-18 · F-21 · done 2026-10-09: `pausePlayOnBreaks` off by default, with `alignBackupSequence` on (T-817), the maintainer's decision on soak j (13 s still with E6 on, 3 s with F-23 and E6 off). E6 stays behind the setting (rule 2).
- 2026-10-09: soak h, the same three midrolls with E6 on and off on `/channel-d`: no ad media and no ad UI either way; the longest still stretch was 1, 1 and 1 s with E6 and 0, 0 and 4 s without (soak f, where E6 never reached the main player: 0 s in 12 midrolls). E6 is not needed to keep ad media out at midroll edges. Whether its default changes is the maintainer's decision (E6 is an existing strategy, rule 2) ([finding](findings/2026-10-08-e6-at-midrolls.md))
- 2026-10-09: the 4 s with E6 off came from the switch to a `popout` backup whose newest sequence was the one the player already had: the player waited 3 s for the next one. E6's restart at the same switch made the player start over on the backup (1 s). Soak d's 7 s (E6 on) had the same wait at a switch between two backups, where E6 does not run. Over the whole sessions: 7 s still with E6 off, 14 s with E6 on (1 s at each of the 6 restarts, and 5 s about a minute after one, T-814). With E6 off the delay behind the stream did not grow across the midrolls (0, -1.7 and +1.4 s). Next: a restart only at a switch to a playlist that lists nothing past what the player got (to be decided by the maintainer), then the default.
- Origin: midrolls later in a load stood still 0 s in soak f, where E6's pause/play went to the picture-by-picture player (C-13), and about 1 s in soaks d and g, where they reached the main player; soak e, with the same C-13 bug, had 2 to 3 s ([backup behind](findings/2026-10-08-backup-behind.md#soaks)).
- Check: midrolls with E6 on the main player (the C-13 build) and with E6 sent nowhere, on the same channels: still seconds, ad overlay, ad media reaching the player, and the player's position after each edge.
- Done when: whether E6 is needed at midroll edges is in a finding; E6 stays (rule 2), and a change of when it runs goes behind a setting with its default recorded.
- 2026-10-08: `pausePlayOnBreaks` (F-21, default on) turns E6 at the break edges off, for a soak pair on one channel (B-049: both sessions get the same midrolls).
- Tests: TS-809, soak, L3-12

### T-810 The video stands still 7 to 8 s in a break that starts right after the page opens
- [x] Status · F-14 · done 2026-10-09: the blank segments. A break whose first polls with ad segments come before any backup is ready gets 3 to 4 of them answered blank (6 to 8 s with no frames), and the player then restarts from position 0; with E6 off a joined break stood still 7 s too, and at level 2 eight blank segments stood the video still 12 s. A backup ready earlier can avoid it for midrolls announced right after the load (T-812); in a break running at the load a backup token can get a preroll of its own (B-052) ([finding](findings/2026-10-08-early-break-stall.md))
- Origin: the four breaks that started 5 to 12 s after the page opened (soaks e and f) stood still 7 to 8 s; midrolls later in a load 0 to 3 s ([backup behind](findings/2026-10-08-backup-behind.md#soaks)).
- Check: the same in record mode (no Purple) and with Purple, at the page load; what the player does in those seconds (first variant, E6 at the load, the break's first polls).
- Done when: the cause is in a finding; a fix task if Purple causes it.
- Tests: L3-02, soak

### T-811 The page's ad UI on a break whose ad segments reached the player
- [x] Status · F-14 · F-20 · done 2026-10-09: the ad's `DATERANGE` lines. In six joins into a running midroll on `/channel-d`, with blanked ad segments reaching the player each time, the ad UI showed for 47 to 49 s with those lines (3 of 3) and not at all without them (3 of 3); `stripAdMarkers` is on by default ([finding](findings/2026-10-08-ad-ui-on-early-breaks.md))
- Origin: in soaks e and f the ad UI (`video-ad-label`, `video-ad-countdown`) showed in 4 of the 5 breaks whose ad segments reached the player (blanked, no ad media from the network): 18 s, 49 s, and on both soak e sessions for the whole 2 hours; it never showed in the 23 breaks whose polls all got a backup. Those 5 breaks came 5 to 12 s after the page opened, before any backup was ready; the exception was a preroll.
- Check: the same kind of break with the ad's `DATERANGE` lines removed (`stripAdMarkers`, F-20) and kept, for instance by opening a channel while another session sees its midroll start (B-049).
- Done when: whether removing those lines keeps the ad UI off is in a finding, with `stripAdMarkers`' default decided on it.
- Tests: TS-811, a join-on-break run

### T-812 Backup tokens at the channel load
- [x] Status · F-19 · F-22 · done 2026-10-09: `prewarmAtLoad` runs F-19's prewarm at the page's usher request, on by default. Scheduled joins into `/channel-d` 5 to 7 s before its midrolls, with no picture-by-picture request before them: with it, a backup replaced the first poll with ad segments and the video never stood still (3 of 3); without it, 2 to 3 polls with ad segments reached the player, blanked, and the video stood still 6 s (2 of 2) ([finding](findings/2026-10-09-prewarm-at-load.md))
- Origin: two of the four breaks in the first seconds after the page opened were midrolls announced 5 and 12 s after it, before any backup token was asked; their first ad segments were answered blank and the video stood still 7 s (T-810).
- Files: `serviceWorker/src/modules/player/player.ts`, `serviceWorker/src/app.controller.ts`
- Done when:
  - with `prewarmBackups`, the page's usher request for a channel also brings tokens for the backup types with no stored master;
  - soaks or joins compare, at midrolls in the first minute of a load, the blank segments and the still video with it and without it;
  - the default is recorded in `docs/feat.md`.
- Tests: TS-409, soak

### T-813 A fresh profile enables the unpacked build too late
- [x] Status · harness · done 2026-10-09: handled in the harness. 3 of 37 L3-13 runs and 1 joiner launch stopped with "the unpacked Purple build is not enabled" after `lib.EXTENSION_WAIT` (45 s); `e2e/run.py` now gives a fresh-profile run one more launch on a new fresh profile (`launches` in the report), and `e2e/join_break.py` three. Why Edge sometimes takes longer on a fresh profile was not looked into.
- Origin: the T-808 runs (`~/purple-recordings/2026-10-08-t808`) and the join runs of 2026-10-08.
- Files: `e2e/run.py`, `e2e/join_break.py`
- Tests: L2-01 after the change

### T-814 Still stretches about a minute after E6's restart at a break end
- [x] Status · E6 · done 2026-10-09: a restart leaves the player with about 1 s of buffer. Soak j, the page player's `getBufferDuration()` each second: with E6 on, 1.0 s (0.4 s at the lowest) in the 3 minutes after each restart at a break end, against 2.6 s before; without restarts 1.7 to 1.8 s across the midrolls. A segment more than 1 s late then stands the video still, as in soak h ([finding](findings/2026-10-08-e6-at-midrolls.md#buffer-after-a-restart-t-814))
- Origin: soak h, E6 on: after the restart at the end of the 23:07:55 midroll (23:09:52), the video stood still 2.5 s from 23:10:42 and 4.5 s from 23:10:54, each after a 2.8 s gap between segment fetches; the E6-off session on the same channel did not stand still then. At level 2 the isolated player kept 2.5 to 3.7 s of buffer after E6's restart at the break end and 3.5 to 5.9 s without it (one run) ([finding](findings/2026-10-08-e6-at-midrolls.md#every-still-stretch-in-the-two-sessions)).
- Check: the player's buffer after a restart and without one, at level 2 (`level2.watch` samples it) and at level 3 if the page's player gives it.
- Done when: whether a restart leaves the player with less buffer is in a finding.
- Tests: L2-09, soak

### T-815 Level 2 does not reproduce the wait at a switch to a backup behind
- [x] Status · B-048 · `sim/` · done 2026-10-09: a stale `sim/` build. `e2e/sim.py` ran `sim/target/release/sim.exe` without building it, and that binary (2026-10-08 13:54) was from before `lag` (18ed5fa): every L2-09 run had backups on the stream clock. `e2e/sim.py` now builds `sim/` before each run, and L2-09 checks that the first backup playlist ends behind the last main one (it failed on the old binary: backup segment 15, main 14). With the rebuilt `sim/`, E6 off: 3 s still in 3 of 3 runs, the backup's newest prefetch being the segment the player had; E6 on: 0 s in 3 of 3 ([E6 at midrolls](findings/2026-10-08-e6-at-midrolls.md#level-2))
- Origin: in soak h (E6 off) and soak d the player waited 3 s and more for a backup to list a sequence past the one it had; L2-09 with E6 off and backups 3 or 5 segments behind drained the buffer to 0.3 s and filled it again within a second.
- Check: the `sim/` request log of an L2-09 run with E6 off: which playlist and segments the player got from the switch until the buffer filled again, against soak h's sequence at 23:47:55 ([`l2_switch_probe.py`](findings/probes/l2_switch_probe.py)).
- Files: `e2e/sim.py`, `e2e/scenarios/l2_09.py`
- Tests: L2-09

### T-816 The player stands still about 3 s at a switch to a backup
- [x] Status · B-048 · B-054 · E6 · done 2026-10-09: sequence numbers. The player asks for the number after the last segment it fetched; the page token's playlist numbers the stream ahead of backup tokens asked earlier (its base moves at each stitched midroll it gets, B-054), so after a few midrolls in a load the first backup playlist lists nothing past the player's number. In soaks d to h, of 20 such switches with no E6 restart, the 4 where the next number took 2.1 s or more stood the video still 3 to 7 s; the 15 where it came within 1.7 s did not. The page player keeps 1.1 to 2.3 s of buffer. E6's restart avoids the wait by starting the player over on the new playlist ([finding](findings/2026-10-09-sequence-numbering.md))
- Origin: the maintainer: the 3 s stalls at breaks are old, and E6 came in to stop them; soak h's 4 s with E6 off (T-809).
- Tests: probes over the soak recordings, L2-09

### T-817 Backup playlists numbered as the page's playlist numbers the same date-time
- [x] Status · B-054 · F-23 · new strategy, behind a setting · done 2026-10-09: on by default, the maintainer's decision on soak j, with `pausePlayOnBreaks` off (T-809). `alignBackupSequence` (F-23, `sequence.ts`) with TS-817; `sim/` `ahead` and L2-10: E6 off, the switch without it skipped 4.4 s of video and waited about 2 s (3 of 3), with it the video went on with no skip and no wait (3 of 3) ([finding](findings/2026-10-09-sequence-numbering.md#numbering-the-backup-as-the-pages-playlist-f-23)). Soak j, the same three midrolls on `/channel-d`: `alignBackupSequence` with E6 off, gaps +2, +2, +2 and 3 s still in 100 min; E6 on without it, gaps +2, -3, -3 and 13 s still (6 s at a switch between backups); no ad overlay in either ([finding](findings/2026-10-09-sequence-numbering.md#soaks-i-and-j-twitchtv)). The defaults changed after it.
- Origin: T-816: the stall at a switch comes from the backup's lower sequence numbers for the same moment.
- Check: while a backup replaces the main playlist, shift its `MEDIA-SEQUENCE` (one line, rule 3) so that its segments get the numbers the page's playlist gives their date-time, from the last main playlist's newest live segment; the main playlist after the break goes back untouched.
- Done when: a level 1 test reproduces the switch with a backup numbered lower and passes with the shift; L2-09 with backups numbered lower (a `sim/` per-type sequence offset) stands still 0 s with E6 off; a soak pair compares it with E6 on; the setting and its default are in `docs/feat.md` (the default is the maintainer's decision).
- Tests: unit, L2-09, soak

### T-818 The player stands still for good after a preroll played on backups
- [x] Status · B-029 · B-039 · F-24 · done 2026-10-09, live in soak l: 10 prerolls, one restart each; in the 7 watched to 60 s after, the video went on 57 to 59 s ([soak l](findings/2026-10-09-soak-l.md#prerolls-t-818)). A regression of d7ca73f (E6 at the break edges off). After a preroll Purple played on backups numbered from the live sequence (34636), the page's playlist came back at `MEDIA-SEQUENCE` 9 and the player waited for good (soak k, `/channel-i`, 17 minutes); E6's restart at the break end had covered it, and F-23 has no page segment to number the backups by during a preroll. `restartOnSequenceBack` (F-24, default on) restarts the player when a switch of source brings the numbers down: L2-11 plays at the end 3 of 3 with it, stands still 2 of 2 without ([finding](findings/2026-10-09-preroll-numbering.md))
- Origin: soak k, 2026-10-09 17:32, ext-b.
- Files: `serviceWorker/src/modules/player/player.ts`, `sequence.ts`, `sim/src/` (`fromZero`), `e2e/scenarios/l2_11.py`, `e2e/soak.py`
- Tests: TS-818, L2-11

### T-819 The decoder logs "AVC finishFrame called without active frame" after switches
- [x] Status · E6 · F-09 · done 2026-10-09: soak m with the new order: 2 switches to a 360p backup in 29 breaks (25 in soaks h to l), no still video after any of 363 switches ([soak l](findings/2026-10-09-soak-l.md#soak-m-the-new-order)). Before: the log comes with every change of picture size (720p and 360p), also at the player's own change of quality at a load; around it the `<video>` dropped 0 to 4 frames and corrupted none (soak l, 33 lines). The 360p backup in the middle of a break dropped the picture to 360p (25 switches in soaks h to l) and once came before 6 s of still video; `picture-by-picture` now comes after `mobile_web` and `embed` in F-09's default order ([finding](findings/2026-10-09-soak-l.md#the-decoder-log-and-the-frames-t-819)). 
- Origin: soaks h and j: 1.4 to 2 s after a switch of the playlist source with no restart (to or from `picture-by-picture` 360p, a backup back to the page's playlist), 7 times with E6 off and F-23 off, 8 with F-23 and E6 off, 1 to 3 with E6 on; no still video around them apart from known waits ([`decoder_error_probe.py`](findings/probes/decoder_error_probe.py)).
- Check: whether frames are dropped or shown wrong then (the page player's `getDroppedFrames()` and `getDecodedFrames()` around the switches), and whether the switches to `picture-by-picture` 360p and back bring all of them.
- Done when: the effect on the picture is in a finding; a fix task if frames are lost.
- Tests: soak

### T-820 A switch to a backup token behind in time
- [x] Status · F-25 · done 2026-10-09: `skipBackupBehind` (F-25, default on) with TS-820; soak n: 97 `backupBehind`, no still video after any of 207 changes of source, 18 of them with a gap of 0 or less ([finding](findings/2026-10-09-soak-n.md#breaks-and-switches))
- Origin: soak j 16:08:01 (`alignBackupSequence` on, E6 off): from `popout` to a `site` token asked 0.2 s before, whose playlist listed nothing newer than `popout`'s by date-time and moved 1.5 s later; the video stood still 2 s ([sequence numbering](findings/2026-10-09-sequence-numbering.md#soaks-i-and-j-twitchtv)).
- Done when: a soak with the project's goal (every ad blocked, no still video) has no still stretch from a switch to a backup behind.
- Tests: TS-820, soak

### T-821 Backup tokens while the page's playlist of `/channel-e` stands still
- [x] Status · B-055 · done 2026-10-09: every token's playlist stopped in the same second (page, `site`, `popout`, `embed`), for 20 to 30 s, and moved again together; no backup has segments then. The page's player stops on `ErrorNetworkIO` after about 18 s and stays on its error overlay after the playlists move again ([finding](findings/2026-10-09-soak-n.md#channel-e-b-055))
- Origin: soaks k to m: the player error on `/channel-e` six times, the page's playlist as Twitch sent it.
- Tests: [`backup_advance_probe.py`](findings/probes/backup_advance_probe.py), soak

### T-823 A load with a preroll starts about 3 s later
- [x] Status · B-052 · B-056 · F-09 · F-26 · done 2026-10-10: `parallelBackupFetch` (F-26, default on) with TS-823; L2-12 (each media playlist 440 ms): the first backup 0.92 to 0.93 s after the first playlist with ads with it, 3.19 s without (3 runs each) ([finding](findings/2026-10-10-soak-o.md#level-2-the-types-asked-together-f-26)); soak p, 7 prerolls: the first backup 0.95 to 1.37 s after it, the video moving 4.4 s after the master (median; 3.4 s without a preroll), no still video after the restarts, every ad blocked ([soak p](findings/2026-10-10-soak-p.md)). Before: in soaks m to o, 31 breaks at a load ended on `autoplay` 2.46 to 3.59 s after the page's first playlist with ads; the types before it in F-09's order each had ads of their own (B-052), asked one after another. The video moved 6.5 s after the master (median, 31 loads with a preroll) against 3.4 s (166 loads without) ([finding](findings/2026-10-10-soak-o.md#start-of-a-load-with-a-preroll))
- Origin: soak o, 2026-10-10.
- Check: at a poll with ads, when the first type in F-09's order has ads, the other types' playlists asked at once and the first clean one in F-09's order used; behind a setting, its default the maintainer's decision.
- Done when: a level 1 test shows the other types asked together with the order kept (F-25 included); a level 2 preroll with backups that have their own preroll measures the start with and without it; a soak shows the start of loads with a preroll.
- Tests: unit, L2, soak

### T-808 New preroll after a player reload
- [x] Status · B-045 · Q-018 · done 2026-10-09: no reload kind avoided it. L3-13 reloaded the player at 6 break ends: a soft reload right away brought no new break (0 of 2; 1 of 4 with B-045's), a soft reload 15 s later a preroll (1 of 1), a new token a midroll (1 of 2), a new player and token a break (1 of 1). `reloadAfterAd` stays off ([finding](findings/2026-10-09-reload-kinds.md))
- Origin: a soft reload with the same token at the first live poll after a preroll brought a new preroll in 1 of 2 reloads ([player reload](findings/2026-10-08-ad-break-reload.md)); `reloadAfterAd` stays off.
- Check: L3-11 with the reload delayed, with a new token, and after midrolls.
- Done when: the condition is in `docs/server/` (B-045, Q-018), and `reloadAfterAd`'s default is decided on it.
- Tests: L3-11

### T-824 Black video on HEVC streams (#105)
- [x] Status · E8 · F-11 · B-058 · done 2026-12-10, closed by the maintainer: the Purple paths that broke HEVC streams before 2.7.0 are fixed (T-101: a playlist without ads reaches the player untouched; T-407: a backup in the codec family of the player's variant); not reproduced since, and the test browser does not decode HEVC. Needs a logged-in session in a browser that plays HEVC, or the reporter's test of 2.7.0. Brave 156 on Linux, the browser the runs moved to, does not decode HEVC in Media Source (VA-API flags included), and Twitch's master leaves the HEVC source out for it (`FR_CODEC_NOT_REQUESTED`, and `AUTHZ_NOT_LOGGED_IN` logged out, B-058) ([finding](findings/2026-10-31-hevc-on-brave.md))
- Origin: issue #105 (2025-03-08, a 2.6 release, Firefox 137 beta on Linux): on channels with Enhanced Broadcasting that send HEVC, the video stayed black with Purple on and played with it off. Builds before T-101 regenerated playlists without ads and lost `EXT-X-MAP`, and an fMP4 channel then played in 0 of 18 loads ([finding](findings/2026-10-08-rewritten-playlist-stall.md)); HEVC variants are fMP4. Since T-101 a playlist without ads reaches the player untouched, and since T-407 a backup comes in the codec family of the variant the player is on. The maintainer commented on #105 on 2026-10-10, asking for a test of 2.7.0.
- Check: a channel whose master lists HEVC variants (`hvc1` or `hev1` in `CODECS`), loaded with 2.7.0 and in record mode (no Purple), in Firefox (`e2e/firefox.py`) and Edge: whether Twitch lists HEVC for that browser (`supported_codecs` in the page's usher request), the variant the player takes, the video moving; at a break, the codec of the backup variant and the video at each switch. At level 2, `sim/` with an HEVC rendition (`hevc` in `sim/src/media.rs`) and a break.
- Done when: whether 2.7.0 plays HEVC streams, with and without breaks, is in a finding; a fix task if Purple causes a black video; the result commented on #105.
- Tests: L3 run in Firefox and Edge, L2 scenario with HEVC; TS for any change

### T-825 Audio out of step with the video during a break on Firefox (#112)
- [x] Status · E4 · F-23 · B-054 · B-057 · done 2026-10-31, fix in T-826 (F-27, F-28); commented on #112 the same day. Soaks on Brave 156 (the maintainer moved the browser runs from Edge and Firefox to Brave; Firefox not run). On a TS channel watched for 114 min (`/channel-d`), the player got the segment it had just played again at 9 of 10 midroll starts, and 6 more times inside breaks. Each time it wrote the segment's audio over the same 2 s and appended its video after the video it had, so the picture ran 2 s further behind the sound: 35.7 s behind after the last midroll. No lag on 7 loads without Purple. At the midroll starts the cause is F-23: after stitched breaks the page's playlist dates a segment 0.07 to 1.60 s earlier than the backups' (B-057), and F-23, which numbers backups by date-time rounded up, gave the backup's copy of the page's newest segment the next number ([finding](findings/2026-10-31-same-segment-twice.md))
- Origin: issue #112 (2026-10-19, the Firefox add-on, Firefox 157, not logged in to Twitch, `/channel-ai`; no Purple version, time, console or steps; 2.7.0 has been the addons.mozilla.org version since 2026-10-10): during an ad the video paused briefly and went on, and the audio then skipped "between present and past". The soaks so far had measured still video and decoded frames, never the audio nor the order of the segments the player fetched.
- Files: `e2e/mse-hook.js`, `e2e/recorder.js`, `e2e/lib.py` (`PURPLE_BROWSER`), `e2e/soak.py` (`--all-playlists`, `mse.jsonl`, `mediaLog.jsonl`)
- Done when: the cause is in a finding; a fix task; the result commented on #112.
- Tests: soak ([`time_order_probe.py`](findings/probes/time_order_probe.py), [`av_buffer_probe.py`](findings/probes/av_buffer_probe.py))

### T-826 Backups numbered by the live sequence
- [x] Status · F-23 · F-27 · F-28 · B-054 · B-057 · done 2026-10-31: `alignByLiveSequence` (F-27) and `restartOnRepeat` (F-28), both on by default, with TS-826. L2-13: by date-time the live segment at the switch requested again and the audio and video ends 2.03 s apart, by live number neither (3 runs each). The first soak with F-27 alone (`/channel-d`, 4 midrolls) had every midroll start continuous and every midroll end fetching the backup's last 4 or 5 segments again (the page's numbers moved 4 or 5 ahead inside the break, B-054): 8 to 10 s of lag each. With F-28, L2-14 (`sim/` `aheadAfterBreak`): one restart at the page's playlist after the break and the ends within 0.06 s, against 8.05 s apart without it (3 runs each); soak `t826-f28`, 3 midrolls on `/channel-al`: 3 restarts (5 and 6 segments), the lag +0.04 s at the end, no still of 2 s or more. Two restarts of F-28 during a preroll, with the page numbered from 0, led to the check only counting a number the new playlist lists ([finding](findings/2026-10-31-same-segment-twice.md#with-f-28))
- Origin: T-825. F-23 numbers a backup by the page's date-time, and after stitched breaks the page's playlist dates a segment 0.07 to 1.60 s earlier than the backups' (B-057). At 9 of 10 midroll starts on `/channel-d` the backup's copy of the page's newest segment got the next number, the player fetched that segment again, and the picture fell 2 s further behind the sound each time ([finding](findings/2026-10-31-same-segment-twice.md)). `EXT-X-TWITCH-LIVE-SEQUENCE` numbers the stream alike on every token.
- Check:
  - F-23's shift from the live numbers when the page's reference playlist and the backup both carry `EXT-X-TWITCH-LIVE-SEQUENCE`: the page's `MEDIA-SEQUENCE` minus its live sequence, minus the backup's; by date-time as today when one of them lacks it. The same for a new playlist of a type already in use (another token of the same type).
  - Inside breaks of the same soak, the player fetched a number it had just fetched from another playlist listing that segment under another URI (4 times), and twice went back 1 and 2 live numbers at a switch: whether these remain with the shift from the live numbers.
- Done when:
  - a level 1 test with a page playlist that dates its segments 0.3 to 1.6 s earlier than the backup's (the same live numbers) gives the backup's copy of the page's newest segment that segment's number, and the date-time fallback keeps today's result;
  - `sim/` dates the page token's segments earlier than the backups' after a stitched midroll (B-057), and L2-13 shows the segment fetched again and the audio/video lag (`e2e/mse-hook.js`) with the shift by date-time, and neither with the live numbers;
  - a soak on a TS channel with stitched midrolls has no live step of 0 or less at the midroll starts (`time_order_probe.py`) and the lag within ±0.15 s (`av_buffer_probe.py`);
  - F-23 in `docs/feat.md` updated.
- Tests: TS-826, L2-13, soak

### T-827 The video stands still 2 s about every 88 s on an fMP4 channel
- [x] Status · B-054 · F-28 · done 2026-10-31: Purple's. With and without Purple on `/channel-ak` at the same time, 18 stills against 2 and a median latency of 10.1 s against 4.3 s. At the end of the midroll the page's playlist came back numbering the stream further ahead (B-054) and the player fetched its last segments again; on an fMP4 stream, one SourceBuffer for both tracks, they went over themselves and the player counted them as 6 s of new buffer, then played at 1.03 to bring its latency down and ran the SourceBuffer dry every 88 s. With F-28 (T-826): no still in 33 min, latency median 1.83 s, two restarts at the midroll ends ([finding](findings/2026-10-31-fmp4-stills.md))
- Origin: T-825, soak `ext-hop` (Purple on, Brave): on `/channel-aj` (fMP4, one SourceBuffer for both tracks) the video stood still 2 to 3 s 68 times in 116 min, about every 88 s, with breaks and without, at about 15 s of latency. At a still the SourceBuffer ended 0.1 s past the playhead while the player counted 15 s of buffer. TS loads the same night: 0 to 2 stills each. No session without Purple on that channel ([finding](findings/2026-10-31-same-segment-twice.md#fmp4-channel)).
- Check: a record-mode session (no Purple) next to an extension session on an fMP4 channel: stills, latency, the SourceBuffer's end against the playhead, the player's appends per segment.
- Done when: the cause is in a finding; a fix task if Purple causes it.
- Tests: soak

### T-828 The page pauses the player at a break and does not play it again
- [x] Status · done 2026-10-31: the test harness's, not Purple's or Twitch's. The browser put the page's player on the desktop's media controls (MPRIS on Linux), headless and with `--mute-audio`, and media keys, Bluetooth earbuds and an audio output going away paused it: an MPRIS `Pause` on the level 2 page gives the same `pause` to the worker, with and without Purple. Six such pauses in the soaks of 2026-10-30 and 2026-10-31, three of them at the same instant in three browsers (one without Purple) when the earbuds dropped. `e2e/lib.py` adds `HardwareMediaKeyHandling` to `--disable-features` in every mode ([finding](findings/2026-10-31-page-pause-mpris.md))
- Origin: 2026-10-31, two soaks with F-27 and F-28 (Brave, logged out): Twitch's page called the player's `pause` (a `pause` to the worker with no `pause` from Purple) and no `play` followed; the player seeked to 0 and stayed paused with nothing buffered, and the soak left the channel 3 minutes later. 15:21:37 on `/channel-ak` (fMP4), 2.7 min into a midroll with only markers (`MARKED_LIVE`), right after a switch to the 360p `autoplay` backup; 15:25:40 on `/channel-d` (TS), 5 s into such a midroll. On `/channel-d` the page had also paused at 15:22:13 and played again 2.3 s later, outside a break. No such pause in the other soaks of 2026-10-30 and 2026-10-31 (about 20 midrolls with only markers).
- Check: the page's calls to the player around those breaks (the React player state, the `edge.ads.twitch.tv` requests Purple blocks, F-04), with and without Purple on the same channel; whether a missing `play` after a page `pause` can be answered by Purple.
- Done when: the cause is in a finding; a fix task if Purple causes it.
- Tests: `docs/findings/probes/mpris_pause_probe.py` (no MPRIS name with the harness's flags; with `--media-keys`, the pause), L2-01 and L3-01 (extension) with the flag

### T-829 Picture and sound still apart at breaks on 2.7.1, fMP4 channel (#112)
- [x] Status · F-25 · F-28 · F-29 · B-036 · B-054 · B-059 · done 2026-11-25: fix F-29 (2.7.2); #112 closed 2026-11-25, the endless loading reported there goes on in #113 (T-838). The cause, in Firefox on fMP4 channels: the player frees the buffer behind the playhead with short removals, which in its one SourceBuffer take the video up to its next key frame and the audio only over the range asked, so old audio stays behind with no video; a pause and play starts the player's timeline over at 0, on top of that audio, and Firefox, which reads audio ahead, played it until new appends covered it: the sound went between the present and up to a minute before. With 2.7.1 F-28's restart did that at the end of each midroll; a viewer's pause and play does it without Purple. A visible Firefox with the sound on, fake breaks and pauses on `/channel-ap`: 4 to 37 ranges of old audio (5 to 56 s) on the new timeline and 4 to 27 audio gaps (0.7 to 5.9 s) after each of 18 restarts with 2.7.1, 3 to 47 ranges and 5 to 28 gaps after each of 9 without Purple; with F-29 (`widenBufferRemovals`, a removal from the buffered start starts at 0) one range of 0.2 to 0.4 s and at most one gap of 16 ms after each of 9. TS channels give each track its own SourceBuffer and were left with no old audio. On Brave (2026-11-06, `/channel-ao`, 2 stitched midrolls) the player fetched no segment twice and had no still; Chromium's playing of the old audio was not measured ([finding](findings/2026-11-07-firefox-audio-left-behind.md), [Brave](findings/2026-11-06-fmp4-breaks-on-2.7.1.md))
- Origin: issue #112, the reporter's comment of 2026-11-04 after 2.7.1 (T-826): it still happened on `/channel-ao`, "not to the same intensity, but still very distracting". The Firefox add-on (Firefox 157 in the first report); no time or Purple version given. `/channel-ao` serves fMP4 (`.mp4` with `EXT-X-MAP`, `avc1` and `mp4a` in each variant, B-023), where IVS appends both tracks to one SourceBuffer; the runs of T-825 and T-826 measured the lag between audio and video on TS channels only.
- Check: a soak on `/channel-ao` with the 2.7.1 build (extension, `--debug --all-playlists`) next to one without Purple, through the same breaks: the live step of every segment the player fetched at each change of source (`time_order_probe.py`), F-28's and F-24's restarts, still video and latency (`stills_probe.py`), playlists merged or blanked inside breaks (no clean backup).
- Check (Firefox): `soak.py --browser firefox --visible --audio --fake-breaks 60:25 --pauses --moz-log "timestamp,MediaFormatReader:4,MediaSource:4"` on an fMP4 channel with the 2.7.1 build, the same with F-29, and `--fake-breaks 60:0 --pauses` without Purple; `firefox_audio_islands_probe.py` for the old audio at each restart, `firefox_media_log_probe.py` for the decoded audio and the errors per break.
- Done when: the cause is in a finding; a fix task if Purple causes it; the result commented on #112.
- Tests: TS-829 (`buffer-removal.spec.ts`, `page.int.spec.ts`); soak (Firefox, fake breaks and pauses, `firefox_audio_islands_probe.py`)

### T-830 The bundle added twice to the page on Firefox
- [x] Status · done 2026-11-07: `content-script.js` looked for `app/bundle.js` among the content scripts of `runtime.getManifest()`, which Firefox lists as full `moz-extension://` URLs, so on Firefox 128 and later it added the bundle to the page as a `<script>` element besides the `MAIN` world content script. The content script's run hooked the page; the second copy failed at its top-level `let` before running any code (`SyntaxError: redeclaration of let b` on every Twitch page). It now also takes a path ending with `/app/bundle.js` ([finding](findings/2026-11-07-firefox-bundle-twice.md))
- Origin: 2026-11-07, the first Firefox soak that kept the page's console (T-829): one error naming `bundle.js` at each page load, the directory and the channel.
- Check: the `<script>` elements added to the page and the runs that replace `window.Worker`, with the 2.7.1 build and with the fix (`firefox_bundle_twice_probe.py`).
- Done when: no `<script>` element and no console error naming `bundle.js` on Firefox 157; the content script still adds the bundle on Firefox before 128.
- Tests: `platform/test/content-script.firefox.spec.ts` (the manifest as Firefox returns it), `content-script.spec.ts`, `firefox_bundle_twice_probe.py`; in the Firefox run with the fix of 2026-11-07 (`ff-fix`), no console error naming `bundle.js` (one per page with 2.7.1)

### T-831 Overlapping polls record the wrong source
- [x] Status · F-24 · F-25 · done 2026-11-08: `onFetch` takes turns (a poll starts after the one before it gave its playlist, or after `POLL_TURN_MS` = 5 s) and `playlistFor` returns the source with the playlist, so each poll records the source of the one it gave; before the fix, `Player.source` is one field for every poll, set to the page's at the start of `onFetch` and read by `followSequence` after the await. When a poll starts while another waits for its backups, one of them records the other's source in `delivered`: a page playlist (blanked) recorded under the backup the other poll gave. At the next poll from that backup, F-24's restart and F-25's check see the same source and do not run ([finding](findings/2026-11-08-overlapping-polls-source.md))
- Origin: 2026-11-08, a review of `player.ts` for model checking of the poll logic; reproduced on `main` with `overlapping_polls_probe.ts`.
- Check: whether two media playlist requests are ever in flight in one worker (the worker log with the start and the end of each request): at a quality switch, and with the picture-by-picture players the page creates in the main player's worker (B-051, C-13). Done 2026-11-08, 2 soaks on Brave (`poll_overlap_probe.py`): none in 5,487 requests, 44 workers; a quality switch was not among them.
- Done when: a level 1 test with two overlapping polls, their backups answered in either order, fails on `main`; with the fix each poll records the source of the playlist it gave.
- Model (T-010): `bun run model:check` and `bun run model:verify` break `recordedIsDelivered` and `noWait` with two polls in flight (shortest: 10 and 11 steps): also a slower poll gives the player an older playlist after a newer one, and the player waits for numbers past it. The fix changed `player.qnt` too (a poll starts when none waits) and `bun run model:traces`; both invariants hold in every state (`exhaustivePolls`).
- Tests: TS-831 (`polls.spec.ts`, failing on `main` before the fix), `overlapping_polls_probe.ts`

### T-832 F-28 skipped after a blanked or merged playlist
- [x] Status · F-14 · F-28 · E5 · B-054 · done 2026-11-08: `Player` keeps the newest live segment the player has across the page's playlists blanked or merged (`newestLiveContent`, `delivered.newestLive`: the larger of the new one and the one kept, until a restart), so F-28 runs at the end of the break; before the fix `followSequence` checked for a live segment the player already has only when the playlist given before has a live number, and the page's playlist blanked (F-14) or merged (E5) inside a break has none (its ad segments, or the `twitch-stitched-ad` `DATERANGE` over the replaced ones). At the end of a break whose last playlists were the page's, its playlist comes back numbering the stream further ahead (B-054) and the player fetches again live segments it already has, with no restart: 2 in the probe after a blanked playlist, 4 after merged ones, with the page 4 further ahead ([finding](findings/2026-11-08-repeat-after-blanked-playlist.md))
- Origin: 2026-11-08, a model of the numbering across polls checked with a model checker; reproduced on `main` with `repeat_after_blank_probe.ts`.
- Check: soaks with `--all-playlists`: the live step of each segment the player fetched at the end of breaks whose last playlists were merged or blanked (`time_order_probe.py`). Done 2026-11-08 (2 soaks on Brave, one with no backups): the case is not seen on Twitch: in the 4 breaks with only the page's playlists (2 prerolls, 2 midrolls) the page's next playlist listed no file the player had; the first version of the fix restarted the player at the end of each of them, and `newestLiveContent` was changed (playlists with live segments after the ad segments, B-060; TS-832).
- Done when: a level 1 test with a backup, then the page's playlist blanked or merged, then the page's playlist further ahead after the break fails on `main`; with the fix the player fetches no live segment it already has (a restart, or a playlist that lists none); TS-826 unchanged.
- Model (T-010): `bun run model:check` and `bun run model:verify` break `noRepeat` this way, also with one poll at a time (shortest: 19 steps). The fix changed `player.qnt` too (`held`, `carried`) and `bun run model:traces`; `noRepeat` holds in every state (`exhaustivePolls`).
- Tests: TS-832 (`polls.spec.ts`, failing on `main` before the fix), `repeat_after_blank_probe.ts`
- Tests: TS-832 (written with the fix), `repeat_after_blank_probe.ts`, soak

### T-833 The video stands still while the sound plays on, then stays behind it, on 2.7.3 (#112)
- [x] Status · F-28 · F-25 · B-048 · B-054 · done 2026-11-21: Purple's, from 2.7.3 (T-832). `followSequence` kept the newest live segment across playlists but took the player's last number to be the newest number of the last playlist given; after a playlist that ends below it (the same source, a backup from a node behind, B-048) the next one up to date looked like a repeat, and live segments the player had got blank, listed live by a backup later, were counted as held. F-28 restarted the player with nothing to fetch again. The newest number given is now kept until a restart (the player waits past its last number), and a playlist adds only the live segments it lists past it (`newestLiveContent(..., after)`); F-25 compares with that number too. On random polls (`t833_differential_probe.ts`, 5,000 runs): 2.7.2 6,707 restarts and 1,421 live segments fetched again, 2.7.3 9,733 and 212, the fix 7,243 and 212. Firefox 157 with fake breaks and backups behind: 17 F-28 restarts against 0 for 2.7.2 in 4.6 min on `/channel-ar` (TS), 35 against 1 in 13.3 min on `/channel-aj` (fMP4); no video still with the sound on in any run, old audio after a restart 0.3 s at most (F-29). The reporter's still with the sound on was not reproduced; on Twitch the F-28 restarts seen each came before a real repeat. #112 closed 2026-11-25 ([finding](findings/2026-11-20-f28-restart-after-behind.md))
- Origin: issue #112, the reporter's comments after 2.7.3: on 2026-11-10 "2.7.3 might have fixed it"; on 2026-11-15 "didn't completely fix it" on `/channel-ar`, "VERY BAD": the video "randomly freezes", the audio keeps going, and when the video moves again picture and sound are apart until a stop and play or a reload. The Firefox add-on (Firefox 157 in the first report); no time, console or link to breaks given. `/channel-ar` serves TS (`.ts`, no `EXT-X-MAP`, checked 2026-11-20): a 480p60 source (`avc1.64001F`, `mp4a.40.2`) and 480p, 360p and 160p transcodes at 30 fps, 2 s segments, live around the clock. On TS channels IVS gives each track its own SourceBuffer (T-829), so F-29 does not apply; the stills of T-825 (a segment fetched twice) and T-827 (fMP4) were fixed by F-27 and F-28.
- Hypothesis (the maintainer, 2026-11-20): the 2.7.3 changes (T-831, T-832, after the formal models of T-010). In `followSequence` the newest live segment kept (`delivered.newestLive`) is never lower than 2.7.2's, so F-28 restarts at every repeat 2.7.2 restarted at; it can restart where 2.7.2 did not, when a later playlist numbers the live segments lower than one kept from the page's merged playlist inside a break (B-054), and each such restart is a pause and play. The turns (`POLL_TURN_MS`) wait only when two polls are in flight, not seen on twitch.tv (T-831). The models assume one numbering of the live segments across the page and the backups.
- Check: a Firefox soak on `/channel-ar` with the 2.7.3 build (`soak.py --browser firefox --mode extension --debug --all-playlists --audio --moz-log "timestamp,MediaFormatReader:4,MediaSource:4"`) next to one without Purple at the same time, through the same breaks: still video (`stills_probe.py`) and when each still starts against the breaks, Purple's switches and restarts (F-24, F-28); the video and audio SourceBuffers' buffered ends against the playhead at each still; the live step of every segment fetched (`time_order_probe.py`); decoder errors and dropped frames (`firefox_media_log_probe.py`). The same on Brave if Firefox shows it with Purple only.
- Done when: the cause is in a finding; a fix task if Purple causes it; the result commented on #112.
- Model (T-010): `player.qnt` has an answer from a node behind (`behind`) and `noNeedlessRestart`; with 2.7.3's logic `model:check` broke it in 42 ms, with the fix it holds in `model:check`'s 20,000 random runs with the other invariants, and `model:traces` keeps a trace through a `behind` answer. `model:verify` (TLC), 2026-11-21: `noNeedlessRestart`, `recordedIsDelivered`, `noWait`, `noRepeat` and `noMiss` hold in all 1,520,693 states of `exhaustivePolls` (229,012,418 generated, depth 34, 16 to 18 min each), `serverOrToken` in every state of `exhaustiveTokens`.
- Tests: TS-833 (`polls.spec.ts`, failing on 2.7.3, passing on 2.7.2 and with the fix), `t833_differential_probe.ts`, `player-model.int.spec.ts`; soak (Firefox, fake breaks with `--fake-behind`, 2.7.2 and 2.7.3)

### T-834 Every test Firefox paused at once
- [x] Status · done 2026-11-20: the test harness's, as T-828 on Chromium. Firefox puts each page's player on the desktop's media controls (MPRIS on Linux: `org.mpris.MediaPlayer2.firefox.instance_*`, also headless and muted), and a media key, earbuds or an audio output going away paused them all. `e2e/firefox.py` sets `media.hardwaremediakeys.enabled` to false: a test Firefox playing a channel shows no MPRIS name.
- Origin: 2026-11-20, T-833 runs: at 22:12:5x, 22:26:3x to 22:26:5x and 22:35:2x to 22:35:3x the `<video>` of 2, 3 and 5 Firefox sessions (with and without Purple, on `/channel-ar` and `/channel-aj`) went paused with `currentTime` 0 within seconds of each other and did not play again.
- Done when: no MPRIS name for a test Firefox that plays.
- Tests: `busctl --user list` with a test Firefox playing (none with the pref, one per instance before)

### T-835 Audio gaps of about 400 ms after some restarts on Firefox, fMP4
- [x] Status · F-29 · done 2026-11-21: the page's player, at a viewer's pause and play. After the play it appends media it had in hand with the timestampOffset of the timeline before the pause, then calls `abort()` and moves the offset so the new timeline starts at 0; the 0.1 s appended stays, on the new timeline, where the playhead was on the old one. When the new timeline gets there Firefox reads the old frame ahead: a gap of 395 ms in the decoded audio when the new audio before it is not appended yet, 11 ms when it is. 4 of 17 timeline restarts left old media in the run with pauses (the pause at the moment Purple changes to the backup) and the 2 pauses from the desktop's media controls in another; none of Purple's own 69 restarts (F-24, F-28) did. F-29 widens removals and does not see an append. Not settled: the same pauses without Purple (logged out, a pause ad covers the play button) ([finding](findings/2026-11-21-audio-gap-after-pause.md))
- Origin: 2026-11-20, `firefox_audio_islands_probe.py` on `/channel-aj` (fMP4): after 3 of 17 timeline restarts of the 2.7.3 run with pauses an audio gap of 395 ms, and after 2 of 3 restarts of the 2.7.2 build 411 ms at most; with F-29 on 2026-11-07 the largest was 16 ms.
- Check: which restarts give them (a pause, F-28, F-24) and where the gap is against the appends (mozlog, mse.jsonl); the same without Purple (`--fake-breaks 60:0 --pauses`).
- Done when: the cause is in a finding; a fix task if Purple causes it.
- Tests: soak (Firefox), `firefox_audio_islands_probe.py`, `stale_append_probe.py`

### T-836 A merged playlist lists one backup segment under two numbers
- [x] Status · E5 · F-13 · F-27 · F-28 · B-057 · done 2026-11-21: `mergeWithBackups` matches an ad segment with the backup's segment of its live number (`EXT-X-TWITCH-LIVE-SEQUENCE` + index, `liveBase`) when the page's playlist and the backup both number their segments by it, under `alignByLiveSequence` (F-27's setting, default on); by date-time otherwise. By date-time, with the page dated 1.5 s apart, the first ad segment got the live segment the page lists just before it and every replacement came one segment late. Random polls, 5,000 runs: 212 live segments fetched again before, none after (7,243 restarts to 7,230). Firefox 157 on `/channel-ar` (TS) with fake breaks that make Purple merge and the page dated 1.5 s early (`--fake-merge -1500`), 9 minutes: with 2.7.3 the video buffered 7.9 s past the audio (about 2 s more at each break), 21 live segments fetched again, 135 s with the sound on and the picture still, 3,487 frames dropped; with the fix 0.00 s, 2, 3 s and 12. That is the still with the sound on of #112 on this channel (T-833's origin). Level 2 (L2-15, `sim/` with `breaksSooner`): with the bundle of before the fix the merged playlist lists the page's live segment 14 and then a backup's 14 and the player requests it again; with the fix it does not. On twitch.tv the same day, 5 Firefox sessions going from channel to channel (`--hop 40`, 33 loads, 19 prerolls): Purple gave a backup 1,324 times and merged none, so the case was not seen there. Open: how often every backup carries ads on Twitch (T-838); #112 closed 2026-11-25 ([finding](findings/2026-11-21-merge-by-live-number.md))
- Origin: 2026-11-21, `t833_differential_probe.ts` (level 1): when the page's playlist dates its segments 1.4 to 1.6 s apart from the backups' (B-057, after stitched breaks), `mergeWithBackups` replaces an ad segment with the backup segment nearest in date-time, which can be the one the page lists as its own live segment just before: the player fetches that live segment twice (in 2.7.2, 2.7.3 and with T-833's fix alike). `newestLiveContent` then counts the replaced segment as the live segment of its position, one past the one it holds, and F-28 restarts the player at the next playlist with nothing to fetch again (9 of 5,000 runs).
- Check: the date-time offsets between the page's and the backups' playlists inside breaks on Twitch (soaks with `--all-playlists`, the merged playlists given); whether a replacement may repeat a segment the page lists, or come from a backup's live number instead of the nearest date-time.
- Done when: a level 1 test with the page dated 1.5 s off fails; with the fix the merged playlist lists no live segment twice.
- Tests: TS-836 (`m3u8.spec.ts`, `polls.spec.ts`, failing before the fix), L2-15, `t833_differential_probe.ts`; soak (Firefox, `--fake-merge`, 2.7.3 next to the fix), `av_buffer_probe.py`, `merge_identity_probe.py`

### T-837 The player stutters after a while, logged in at 1440p
- [x] Status · F-24 · F-28 · done 2026-12-10, closed by the maintainer: with Purple the player dropped frames as without it (254 against 188 in 15 minutes), and no backup changed codec or size at a break; no cause in Purple found. Every backup type Purple used listed 1440p60 too (`site`, `embed`, `popout`, `frontpage`, `mobile_web`), so a break changed neither codec nor size; no video still with the sound on; frames dropped as without Purple (254 against 188 in 15 min). Each restart by Purple (F-24, F-28) cost about half a second of picture (16 to 46 frames decoded in that second instead of 60) and kept 1440p60; with backups behind (`--fake-behind 0.3`), 2.7.3 restarted the player 32 times in 10 minutes, three of them in 13 s of one break (T-833, fixed), with 10 s of still picture in all. A stitched midroll that came during the run ended with one F-28 restart.
- Origin: the maintainer, 2026-11-21: the stills of issue #112 also seen on Brave, logged in at 1440p, after a good while of watching, during or after a break; on Chromium the sound stays with the picture.
- Check: whether the stutters are Purple's restarts (the debug console's `segment again` and `sequence back` at the moment of a stutter); a long logged-in session at 1440p with stitched midrolls, with and without Purple; the same on a Chromium browser that decodes HEVC.
- Done when: the cause is in a finding; a fix task if Purple causes it.
- Tests: soak (Firefox, `--profile`, the page's quality at 1440p60, `--fake-breaks`)

### T-838 The player loads until the break ends, on 2.8.0 (#113)
- [x] Status · F-14 · F-09 · F-26 · B-061 · F-33 · done 2026-11-27: Twitch's (no clean source), with holes left by Purple's blank segments. On the logged-in test profile, Firefox 161, 14 live loads (2 with a page preroll): at both prerolls every web backup type had ads for 40 s with the page's headers, without `Authorization` and with `Client-ID` alone; `autoplay` had none, `picture-by-picture` none with the page's headers; without `Authorization` more backups had ads, not fewer (B-061). In the reporter's preroll even `autoplay` and `picture-by-picture` had ads, so the player had nothing to play until the break ended, as with Brave's scriptlet the same week (`ryanbr/TwitchAdSolutions#268`). After such breaks the blank segments left holes in the player's buffer where it stood 15 to 18 s (T-839), which F-33 moves over. The `conflict ... when=after` lines were twitch.tv's own wrapper of `fetch` and XHR `open`, which calls through to Purple's hooks (seen with Purple alone, logged in and out); the check now counts a hook as kept when calls reached it since the load before. The backups' usher query (`play_session_id`, `acmb`, as Purple and Brave's scriptlet send it) changes nothing (60 loads, 14 prerolls). Purple's part: the first poll of a preroll came before F-22's tokens, so its ads went out blank; F-34 (`awaitPendingTokens`, default on) waits for the tokens in flight, 2 s at most (A/B on twitch.tv: 0 of 5 prerolls with blank segments against 1 of 8). With fake breaks where no backup is clean the player waits out the break either way, and is back 3.1 s after it with F-33 and F-34 against 6.3 s without (median of 8) ([finding](findings/2026-11-27-logged-in-backups.md)). The types asked with platform `android` are spared (B-063): F-35 (`androidBackups`, default on) adds `site@android`, first in the chain, and `picture-by-picture@android`; logged in, 8 of 10 breaks in two sessions were given by `site@android` alone at the page's quality (all 4 with it first, 2 of them midrolls), with no blank segment, where the web types were `ads` as in the reporter's log. Open: the reporter's log with the build (their `autoplay`, asked with `android`, had ads); the channels of the issue while live; T-841
- Origin: issue #113, 2026-11-25, the reporter of #112 (whose desync they call resolved): "whenever an ad happens it reloads eternally (until the \"ad\" ends)", "it gets stuck in endless loading until the unseen ad ends", on `/channel-ai` and `/channel-at`; the reporter's guess is a change in Twitch's playlists. No browser, version, break type or log given (the Firefox add-on in #112, 2.8.0 public on addons.mozilla.org since 2026-11-21). No report of a change in Brave's scriptlet or in `ryanbr/TwitchAdSolutions` since 2026-08-28.
- Log (the reporter, 2026-11-25, on #113): Purple 2.8.0 from Firefox Add-ons, Firefox 161 on Windows, logged in to Twitch, the extension (the userscript before gave the same); it happens at prerolls and midrolls. `/channel-au`, one preroll (`stitched`, declared 30 s) seen twice, before and after the player's quality went from 360p to 480p. First every type `noMaster` 5 to 7 ms after the break started (no master of its own yet), 8 segments blanked, 1.1 s; then every type `ads`, 0.6 to 1.4 s after the start, where the log ends. The page's token: `hide_ads` false, `show_ads` and `server_ads` true. `conflict what=fetch when=after` and `what=xhr when=after`: another script replaced the page's `fetch` and XHR `open` after Purple's bundle (in the log of #114 too).
- Hypothesis: with the viewer logged in, the backup tokens carry the page's `Authorization` (F-05, as Brave's scriptlet, `gqlRequest`) and so the viewer's ad state, and at a preroll every type has ads; the page's playlist then reaches the player with the ad segments answered by the blank segment (F-14) and the player has nothing to play until the break ends. Logged out on 2026-11-21 (T-836, 33 loads, 19 prerolls) every break had a clean backup. Not known: whether a token without `Authorization` gives a clean backup while the logged-in page has a preroll (Q-009, TR-007), and what replaced `fetch` and XHR (another extension, or the page itself on Firefox 161).
- Asked on #113, 2026-11-25: the browser and the Purple version, preroll or midroll, logged in or not, and the channel's Purple log (F-31).
- Check: logged in (the test profile), prerolls on `/channel-ai`, `/channel-at` and `/channel-au`: each type's backup with the page's headers and without `Authorization`, at the same moment; the `conflict` lines on a profile with Purple alone. Then Firefox and Brave sessions with 2.8.0, logged out, going in and out of the channels for prerolls and staying for midrolls (`soak.py --hop`, `--debug --all-playlists`): per break, each backup type's answer (ads, its own break announced, no master, behind), what Purple gave the player (backup, merged, blanked) and the seconds the `<video>` waited; the playlists at breaks against B-0xx in `docs/server/`.
- Done when: the cause is in a finding; a fix task if Purple causes it; the result commented on #113.
- Tests: soak (Firefox and Brave, 2.8.0)

### T-839 Picture and sound 6 s apart after F-28's restart in a stitched midroll, on 2.8.0 (#114)
- [x] Status · F-14 · F-28 · F-31 · F-33 · done 2026-11-27: Purple's blank segments. An ad segment answered with the blank segment (F-14) holds no media; on a TS channel in Firefox 161 the next segment's video covered the hole and its audio did not, and the playhead stood at the hole 15 and 18 s with 16 s buffered after it until the Twitch player sought ahead (soak with backups that get ads 4 s after they come clean, `--fake-sour 4`: 4 stills, 40 s in 12 min). The 5.93 s of #114's `avsync` line was the end of 17 ms of video left from before F-28's restart, read as the buffer's end; `avsync` now reads the range that holds the playhead. Fix F-33 (`page/gap-jump.ts`, `jumpBufferGaps`, default on): in the same run 2 stills, 6 s, two holes moved over, the buffered ends 0.01 s apart at the end ([finding](findings/2026-11-27-audio-hole-after-blank.md)). Open: the reporter's log with the build; the same run on Brave and on an fMP4 channel; the comment on #114
- Origin: issue #114, 2026-11-26, the reporter of #112 and #113: "Audio continues to desync", with the Purple log of `/channel-av`: Purple 2.8.0, Firefox 161 on Windows, settings at their defaults, the player at 480p, H.264 and AAC. Five `csai` midrolls of 60 s blocked with no backup and the sound with the picture (buffered ends 0.01 to 0.04 s apart). Then a `stitched` midroll declared 89 s, 159.6 s long: `site`, `popout`, `frontpage` and `embed` each clean, then with ads 1 to 6 s later; `site`, `popout`, `frontpage` and `mobile_web` behind later; `picture-by-picture` (360p) the backup at its end. Inside it the decoded picture went from 640x360 to 852x480 and back seven times, each 852x480 stretch 60 frames (one 2 s segment at 30 fps). At 09:56:36 F-28 restarted the player (`segmentRepeat`, 3 segments); 2 s later the audio's buffered end was 5.93 s before the video's, the video stood still 3 s, and at the break's end the gap was 5.95 s. The reporter suggests a pause and play after each ad.
- Hypothesis: the switches between backups of different variants inside the break (F-10's skip, F-25's behind) give the player one playlist whose segments change rendition and source every few polls; after F-28's restart the player appended about 6 s more video than audio (one SourceBuffer per track on a TS channel). T-836 (the merge, fixed in 2.8.0) gave the same shape with segments merged; here none was (`replaced=0`).
- Check: a Firefox 161 soak with 2.8.0 on a TS channel through stitched midrolls with fake breaks whose backups get ads a few seconds after they come clean (`--fake-breaks`), and on `/channel-av`: the source and the variant of each playlist given, the live number of every segment fetched (`time_order_probe.py`), each SourceBuffer's appends and buffered ends around F-28's restarts (`av_buffer_probe.py`).
- Done when: the cause is in a finding; a fix task if Purple causes it; the result commented on #114.
- Tests: soak (Firefox 161), level 1 test of the polls once the path is known

### T-840 New tokens for backups with ads, inside a break
- [x] Status · F-09 · F-10 · F-26 · B-052 · B-061 · B-062 · done 2026-11-27: Twitch's, no fix in the token choice. At 2 midrolls (logged out) the tokens asked 13 to 20 minutes before had ad segments with the page, from 5 s before its overlay to 10 s after, and the tokens asked inside the break had them from their second answer to past the old ones; `autoplay` none, old or new; at a logged-in preroll `picture-by-picture` and `autoplay` none, old or new (B-062). Keeping a token through a break does not give a clean backup ([finding](findings/2026-11-27-logged-in-backups.md#old-and-new-tokens-through-a-midroll-t-840))
- Origin: 2026-11-27, T-838 and T-839. A backup token asked while the page plays a preroll gets a preroll of its own about 5 s later, which lasts as long as the page's (B-061, 14 prerolls); Purple drops the master of a type whose backup has ads and asks it a new token (F-09, F-10's 5 s skip). In #114's stitched midroll each type came clean and had ads 1 to 6 s later, one after the other, and Purple went from type to type. Not known: whether a type's new token inside a midroll starts a preroll of its own that an older token would not have had.
- Check: soaks with stitched midrolls (logged in and out): for each backup type, a token kept from before the break against a new one asked inside it, read together through the break; the time each lists ads.
- Done when: the answer is in a finding; a fix task if new tokens inside a break keep backups with ads longer.
- Tests: probe (Firefox, midrolls), soak

### T-841 The player holds media at the start of a load and does not play it
- [x] Status · F-24 · F-33 · F-36 · F-37 · done 2026-12-10, closed by the maintainer: not seen again: no load froze in the 4 sessions that ran with F-36 (27 loads); F-36 stays off by default. The cause at the start of a load is not known. In 2.8.1, off by default (the maintainer's decision, 2026-12-02: not seen ending a frozen load): F-36 (`restartStuckPlayer`), the Twitch player's pause and play when a `<video>` that plays holds 8 s or more ahead and was seen still for 6 s, at most once every 15 s; no load froze in the 4 sessions that ran with it (27 loads), so it was not seen ending one; its one restart in the first two was a false one (the page's timers had stopped 8 s while the video played), it now counts the time it saw still, a tick at a time, and the five sessions after that had none (46 more loads, none frozen: 73 loads with F-36 against 2 of 42 before it, on a machine with fewer browsers at once). And F-37 (`restartAfterBlank`): the same soaks showed a second way to the same picture, after breaks of blank segments, with the audio where it was and the video a break further (3 and 12 minutes still; [finding](findings/2026-11-27-audio-hole-after-blank.md#the-two-tracks-apart-after-a-break-f-37)); with F-37 the player was back 2.1 s after each of 10 such breaks (4.0 s without), and 1.1 s after each of 26 in a 40 minute session.
- Origin: 2026-11-27, the soaks of T-838 on Firefox 161 (logged out, `--hop 40`). In 2 of 42 loads the player appended the first segments, the Twitch player moved the playhead to the buffered start (`Play - moving to buffered region 0.02`), and no frame was decoded: the `<video>` was not paused, its buffer grew to 31 s, and the Twitch player moved the playhead 0.1 s every 6 to 7 s (`jumping 0.1s gap`). One (19:28, a build without F-35, `awaitPendingTokens` off) began on the page's own first segments, 7 s before the first ad segment, went on through the backups of a preroll (`site`, `popout`, `autoplay`) and played by itself after 40 s, at 0.62 s. The other (21:10, the first media a clean `picture-by-picture@android` backup of a preroll) lasted the 55 s of the preroll, to F-24's restart; the same type played a midroll of 106 s on that load (3,258 frames). None in the 59 loads of the Firefox 157 soaks of 2026-11-20 and 2026-11-21 (builds without F-33). To the viewer it is the player loading until the preroll ends, with a clean backup in its buffer (#113's words).
- Check: `--hop 15` sessions at the same time on Firefox 161 with the build, with `jumpBufferGaps` off, in record mode (no Purple), and with the build on Firefox 157: loads with no frame decoded for 8 s or more while the buffer holds 2 s or more; then a session with `--moz-log "timestamp,MediaFormatReader:4,MediaSource:4,MediaDecoder:4"` through one of them. Whether a pause and play (E6) ends it at once.
- 2026-11-27, six `--hop 15` sessions at once (the build, `jumpBufferGaps` off twice, record mode twice, Firefox 157): none in 4, 16, 16 and 4 loads, too few to tell the arms apart (logged out most directory cards are gated and the sessions avoid each other's channels); the machine stopped the browsers at 18 minutes. In the two loads seen, the Twitch player's own lines give the playhead at 0.02 s for 3 s and then 0.1 s further at each of its moves: F-33 moved nothing in them. The second ended when F-24's restart emptied the SourceBuffers and the segments were appended again (frames from the next second).
- Done when: the cause is in a finding; a fix task if Purple causes it or can end it (a restart when the playhead stands with media ahead for some seconds).
- Tests: soak (Firefox 161 and 157, `--hop 15`)

### T-842 The stream froze after a stitched midroll with another window in focus, on 2.8.0 (#115)
- [x] Status · F-14 · F-28 · F-31 · F-33 · F-35 · F-36 · F-37 · done 2026-12-10, closed by the maintainer: the log has the shape of #114 (T-839), whose cause 2.8.1 addresses (F-33, F-35, F-37). The log has the shape of #114 (T-839), the cause F-33, F-35 and F-37 address, released in 2.8.1 (2026-12-02). The reporter's answers (2026-12-03): the second `load` was most likely their own reset of the player, the Twitch window was visible on another screen with the focus on the main one, the picture stood while the sound went on, and with the Twitch window in focus it did not freeze but picture and sound went apart. Waiting for a log with 2.8.1 from a break where it freezes. Not known: whether Firefox treats a visible window without focus differently from one in focus.
- Origin: issue #115, 2026-12-02, the reporter of #112 to #114: "Stream froze after an ad while another window was in focus", with the Purple log of `/channel-aw`: Purple 2.8.0 from Firefox Add-ons, Firefox 161 on Windows, settings at their defaults, 480p, H.264 and AAC, TS. 11 `csai` midrolls of 60 s blocked with no backup, the buffered ends 0.01 to 0.05 s apart. At 10:13:08 a `stitched` midroll declared 96 s: `site` and `popout` each clean, then with ads 4.5 and 4.6 s later; `frontpage`, `mobile_web` and `embed` with ads; `picture-by-picture` and `autoplay` behind; `frontpage` and `mobile_web` clean again 58 and 86 s in. It ended at 10:15:18 after 129.8 s on `frontpage`, 2 segments blanked, and F-28 restarted the player (`segmentRepeat`, 4). At 10:15:30, 12 s later, a new `load` (a new worker; F-28's pause and play makes none; no `playerError`). At 10:15:37 a `stitched` midroll declared 96 s again: `frontpage` with ads, `site` and `mobile_web` clean then with ads 5.5 s later, `frontpage` clean; it ended at 10:17:46 after 128.6 s on `mobile_web`, 2 blanked, F-28 again (`segmentRepeat`, 4). 2 s later the audio's buffered end was 5.92 s before the video's, 7.93 s at a `csai` break at 10:18:40 and 7.91 s at its end at 10:19:44, where the log ends. No `stall` line in the whole log.
- Reading: on 2.8.0 `avsync` took the end of the last range of each SourceBuffer, and after a restart a few ms of the old timeline read as about 6 s (T-839); that reading shrinks as appends reach it, and here it grew to 7.9 s and stayed 2 minutes, which fits F-37's case (the audio where it stopped, the video further, after blank segments) more than the remains of the old timeline. A stall open when the page goes away is never written (`pagehide` posts the entries waiting, not the open stall), so a freeze the viewer ended with a reload leaves no line: the 12 s between F-28's restart and the second `load` would be that. Server side: a load inside a stitched midroll got a stitched midroll of the same declared length (B-045 has it for a reload after a preroll); 4.5 minutes of breaks for one declared 96 s.
- Window in the background: F-36 does nothing in a hidden tab, and the stall and frozen-picture checks of F-31 skip it. To check: Firefox on Windows can mark a window covered by another as hidden (window occlusion tracking), and suspends the video decoding of a hidden page after some seconds (`media.suspend-bkgnd-video`); a window in the background that stays visible is not hidden. The reporter's window was not covered (visible on another screen), so occlusion and `media.suspend-bkgnd-video` do not apply.
- Asked on #115, 2026-12-02: whether the page was reloaded by hand at 10:15:30; whether the Twitch window was covered or on another screen; whether the picture stood with the sound going on, or both stood; whether it happens with the Twitch window in focus. Answered 2026-12-03: "Likely was a manual player reset"; "Visible on other screen, focus was on main screen"; "Sound continued, video froze"; with focus "Not at all, but the audio-video desync happened in those cases".
- Check: the build with F-33 to F-37 against 2.8.0 in the soak of T-839 (`--fake-sour 4`) with the Firefox window visible and another window in focus during the breaks, Firefox 161: stills, `visibilityState`, `document.hasFocus()` and the `<video>`'s frames decoded at each break's end, F-33's moves and F-37's restarts; then the reporter's log with 2.8.1.
- Done when: the cause is in a finding; a fix task if Purple causes it (and a stall open at `pagehide` written to the log); the result commented on #115.
- Tests: soak (Firefox 161, window hidden), level 1 test of the stall at `pagehide` if it is fixed

### T-843 Every backup type with ads at a logged-in viewer's stitched midrolls, on 2.8.1 (#113)
- [x] Status · F-09 · F-14 · F-35 · F-37 · B-045 · B-063 · B-064 · done 2026-12-06: Twitch's. Logged in, the breaks now reach the backup tokens asked with `android` and `ios` as they reach the `web` ones: on the test profile (Firefox 161, record mode) `site` with each platform, `popout`, `frontpage`, `mobile_web`, `embed` and `autoplay` listed ad segments at all 4 page prerolls and all 12 breaks of 37 to 95 s watched (old tokens of 0 to 53 minutes and new ones alike), and `picture-by-picture` with any platform at none of the 16 (B-064; on 2026-11-27 no `android` or `ios` type had them logged in, B-063). F-35's `site@android` had ads at every one of them; `picture-by-picture` is the type Purple's chain came clean on, at 640x360. The reporter's breaks had ads on `picture-by-picture` and `picture-by-picture@android` too at 4 of 6, so for that viewer no type and platform measured gives a clean backup (T-845) ([finding](findings/2026-12-06-android-backups-with-ads.md)). `site@android` moved from the head of the chain to before `picture-by-picture` (T-846, the maintainer's decision). Open: the comment on #113
- Origin: issue #113, 2026-12-04, the reporter's comments with 2.8.1: "Persists. I attempted to reset the player and refresh to bypass, but it did not bypass", then "yet again", "Tried various methods to circument to no avail", with the Purple logs of `/channel-ax` and `/channel-ay`: Purple 2.8.1 from Firefox Add-ons, Firefox 161 on Windows, settings at their defaults, logged in (#113, 2026-11-25), 480p30, H.264 and AAC, one SourceBuffer (no `avsync` line in either log).
- Log `/channel-ax`, 2026-12-04, one load from 15:06 to 16:26: 15 `csai` breaks of about 60 s blocked with no backup. At 15:26 a stitched midroll declared 90 s: every type `ads` 2 to 2.6 s in (`site@android` first) but `picture-by-picture` (360p), `mobile_web` clean 17 s in; 125.1 s, 2 blanked, F-28 (`segmentRepeat`, 3). At 15:55 a break that began `csai` (declared 30 s) had its first `backupTry` 52.7 s in: every type `ads` but `picture-by-picture`; 131.6 s, 1 blanked, F-28 (1). At 16:26:39 a stitched midroll declared 45 s: all 9 types `ads` within 5 s, then a stall of both tracks from that moment, 12.3 s (`purple=false`, `hidden=false`), up to a new `load` at 16:26:57 and another at 16:27:29 (the reporter's reset and refresh). The second got a stitched midroll declared 45 s at once (B-045): all 9 types `ads` within 1.6 s, `popout` clean 41 s in, F-37's restart after 26 blank segments.
- Log `/channel-ay`, 2026-12-04, 50 s: a stitched midroll declared 60 s 6.6 s after the load, all 9 types `ads` within 2.7 s; new loads at 18:14:36 and 18:14:57; F-37's restart after 28 blank segments at 18:14:53; at the third load 9 `request what=integrity status=0` lines 4 ms after it (backup tokens asked before the page's integrity token was known; their backups answered `ads`, not `noMaster`), then a stitched midroll declared 60 s again, all 9 types `ads` within 1.9 s, where the log ends.
- Reading: T-838's case (no clean source), now with the `android` types too. Purple answers the ad segments with the blank segment (F-14) and the player waits until a backup comes clean or the break ends; a reload or a reset starts the break over (B-045). F-33 and F-37 shorten the wait after the break; they cannot give the player a clean source.
- Check: on the logged-in test profile, Firefox 161 with 2.8.1, stitched midrolls and prerolls: each type with platform `web`, `android` and `ios` at the same moment (B-063's grid, `logged_in_backups_probe.py`). If `android` still lists no ad segments there, the difference is the account or the region, not the build; if it lists them, B-063 changed after 2026-11-27. Then whether any token Purple can ask (another platform, another playerType) lists none.
- Done when: the answer is in a finding and B-063 updated; a fix task if a token Purple can ask gives a clean backup at these breaks; the result commented on #113.
- Tests: probe (logged in, Firefox 161, `logged_in_backups_probe.py midroll` and `backups --combos`, `--profile login-copy`)

### T-844 `conflict what=xhr when=after` still written on 2.8.1
- [x] Status · F-31 · done 2026-12-06: Purple's, a false line in the diagnostic log (no effect on blocking). T-838's fix counts a replaced hook as kept when calls reached it since the last check. In the logs of #113 with 2.8.1 the `fetch` line is gone and the `xhr` one is not: at 4 of 6 loads (`/channel-ax` 15:06:43 and 16:26:57, `/channel-ay` 18:14:17 and 18:14:36), none at the two loads that came 21 and 33 s after another (16:27:29, 18:14:57). At a page's first load no XHR call has reached Purple's hook yet (the GQL calls before it go by fetch), so twitch.tv's own wrapper of XHR `open` (T-838) read as a conflict. The comment on #113 of 2026-12-02 said the log no longer flags it. Fix: an XHR `open` replaced with no call since the last check is asked once, on an XHR that is never sent (`data:,`, no network), whether it reaches Purple's hook. On twitch.tv with the build (Firefox 161, the probe's `conflict` part, 2026-12-06): no `conflict` line at 12 first loads, logged in and out, twitch.tv's wrapper of XHR `open` at each; 2.8.1 was not run on them ([finding](findings/2026-12-06-xhr-conflict-live.md)).
- Origin: 2026-12-05, the logs of #113 with 2.8.1 (T-843).
- Check: on Firefox 161 with Purple alone, logged in and out: the XHR calls that reach Purple's hook before the first load, and whether twitch.tv's wrapper of `open` calls through to it.
- Done when: a failing level 1 test (twitch.tv's wrapper of XHR `open` installed after Purple, no XHR call before the first load, no `conflict` line expected), then the fix.
- Tests: TS-844 (`page.int.spec.ts`, failing on 2.8.1); probe (`logged_in_backups_probe.py conflict`, Firefox 161, logged in and out)

### T-846 `site@android` out of the head of the backup chain (F-35, B-064)
- [x] Status · F-09 · F-35 · B-064 · done 2026-12-06: `site@android` goes before `picture-by-picture` in the list (after the list when it has none), so the default chain is `site`, `popout`, `frontpage`, `mobile_web`, `embed`, `site@android`, `picture-by-picture`, `picture-by-picture@android`, `autoplay`. It stays in the chain as the last type that lists the source quality, before the 360p ones (T-819). A pinned type (F-10) still goes first; a list of the setting that names it keeps it where it is. On the logged-in test profile with the build (Firefox 161, three soaks, 150 minutes): 8 stitched breaks, each on `picture-by-picture` 0.61 to 1.08 s after the ad segments, no media playlist with ad segments to the player (0 of 305), `site@android` with ads at all 64 tries, the player restarted at each break's end and moving again within 1 s ([finding](findings/2026-12-06-backup-order-logged-in-soak.md)).
- Origin: 2026-12-06, T-843: `site@android` had ads at every logged-in break measured (16), first in the chain since T-838, and logged out it had what `site` had (B-063, B-064). The maintainer chose to move it.
- Done when: the order in `player.ts`, its tests and F-35 in `docs/feat.md`.
- Tests: TS-846 (`player.spec.ts`, failing before the change); soak (Firefox 161, logged in, `soak.py --profile` on copies of the profile)

### T-847 Level 3 playback measures from the reference's testing script
- [x] Status · done 2026-12-06: the soaks record and report per break what the reference script's testing variant logs at each break, written in `e2e/playback-metrics.js` (in the page, every second) and `e2e/break_metrics.py` (for `soak_report.py`): seconds the playhead stood still in the break and after it; each freeze with where it stood in the buffered ranges (a hole, stuck with data ahead, nothing ahead) and the frame counts; the picture frozen with the playhead moving; picture height changes; a replaced `<video>`; jumps; the loading state; the page hidden; pauses; media errors; playback rate; seconds behind live; the playhead and frames 4 s after the end; the main playlist's finished ad block held after the newest segment is live again and the end against the declared ends; the pod's ads marked; per backup type the clean answers after ads on a new token or the same session, the types given to the player, blank segments, tokens; the playhead and frames 3 s and 6 s after each restart Purple asked. On the T-846 soak recordings (made before the page part existed) the first logged-in midroll had its newest segment live again 32 s in and the finished ad block listed 30 s more, at 30 polls.
- Origin: 2026-12-06, the maintainer: bring the reference's testing-script measures into the level 3 runs, for more data on what the player shows during and after breaks (T-845).
- Done when: the page part in `soak.py`'s monitor, the per-break measures in `soak_report.py`, both with bun tests.
- Tests: TS-847 (`e2e/playback-metrics.spec.ts`, `e2e/break-metrics.spec.ts`); `soak_report.py` on the T-846 recordings

### T-845 `picture-by-picture` with ads for the reporter of #113 and not for the test profile
- [x] Status · F-09 · F-10 · F-26 · F-35 · B-064 · B-065 · done 2026-12-06: Twitch's, and not the account. On the test profile `picture-by-picture` with any platform listed no ad segment at 24 logged-in breaks between 02:00 and 07:00 (T-843, T-846); from 16:00 every type and platform listed ad segments at all 11 breaks on 5 channels, `picture-by-picture` included, as in the reporter's logs of 2026-12-04 (B-065). Tokens asked inside a break listed them from their first answer, 0.5 to 1.6 s after the request (528 fresh-wave tokens, and 72 asked as chardido/twizen-adblock asks them: `Client-ID` alone, usher v1; `site@ps4` too). The one source with live segments: `autoplay` (`android`) asked without `Authorization` at the start of the session, 1 to 67 minutes before, at 8 of 11 breaks; its own ads came at other moments ([finding](findings/2026-12-06-backups-all-ads-afternoon.md)). Fix proposed: T-848.
- Reading: the reference script (commit `9c9dc0a`, 2026-12-03) measured the same: about 100 fresh tokens in an 86 s break, each with its own ad; it holds the backup it has instead. Purple asks a new token for each type with ads (F-10, F-26).
- Origin: 2026-12-06, T-843.
- Check: the reporter's next log with 2.8.1, the `backupTry` lines of `picture-by-picture` at each stitched break against the breaks before it that day; on the test profile, `picture-by-picture` through a long session with many breaks on one channel (`logged_in_backups_probe.py midroll --minutes 120`), and on the channels of #113 while live.
- Done when: the difference is in a finding, or the reporter's logs stop showing it; a fix task if a request Purple can make gives that viewer a clean backup.
- Tests: probe (logged in, Firefox 161, `logged_in_backups_probe.py midroll --more --fresh`, `bare_backups_probe.py`)

### T-848 Hold the tokens asked before a break; an `autoplay` backup without `Authorization` (B-065)
- [x] Status · F-06 · F-09 · F-10 · F-22 · F-26 · F-40 · F-41 · B-065 · B-067 · done 2026-12-06: F-40 (`holdBackupTokens`) keeps the first master of a type whose backup has ads next to the new token (a first version that asked no new token left L2-15's break blank: the merge takes the live segments of the new tokens, E5), F-41 (`anonymousAutoplay`) adds `autoplay~anon` before `autoplay` when the page is logged in, its token asked without `Authorization`; both on by default, as the maintainer asked for every improvement of the reference script (F-40 is its hold). The Quint model of the polls (`player.qnt`, T-010) is replayed with `holdBackupTokens` off (one master per type, as it models); the second master is covered by unit and integration tests. Level 2: L2-01 to L2-15 as before (L2-06 has no HEVC on Brave). Three logged-in soaks of 60 minutes (19:58 to 20:58): 6 stitched midrolls, no ad segment in the playlists given to the player, the playhead never still; `autoplay~anon` clean at 22 of 24 reads, `channel_home_live` and `dashboard` at 36 of 49 and 29 of 42, every other type with ads at every read (B-067) ([finding](findings/2026-12-06-reference-port-runs.md)). Not run: the soaks with each setting off. On 2026-12-06 from 16:00, logged in, every token asked inside a break listed ad segments from its first answer, and an `autoplay` (`android`) token asked without `Authorization` before the break gave live segments through 8 of 11 breaks (T-845). Purple asked a new token for each type with ads and tried it 5 s later (F-10, F-26), and asked `autoplay` through the page with the viewer's `Authorization` (F-06).
- Origin: 2026-12-06, T-845.
- Check: logged-in soaks at hours when every type has ads (B-065), each setting on and off: breaks with a clean backup, seconds of blank segments, playhead still (T-847's measures).
- Done when: the settings with level 1 tests (TS-848), the soaks in a finding, defaults in `docs/feat.md`.
- Tests: TS-848; soak (Firefox 161, logged in)

### T-849 Release the ad block Twitch holds after a break (the reference script's `EarlyAdRelease`, `LiveMarkerBreakEnd`)
- [x] Status · F-38 · F-39 · F-15 · F-23 · F-30 · B-060 · B-066 · done 2026-12-06: `early-release.ts` releases a playlist whose stitched ads are over (the live marker in, 2 live segments after the held block) as Twitch gives it after the block; `player.ts` gives it to the player for the page's playlist and for a backup, the break's state ends there and no reload follows (F-15). In the level 3 recordings Twitch kept the block 14 to 38 s after the marker (median 29.9 s, 146 breaks) and numbered the live segments after it as before (89 of 89) ([finding](findings/2026-12-06-held-ad-block.md)). In the logged-in soaks F-38 gave the player the page's playlist 1.8 to 2.5 s after the live marker at all 6 midrolls, 25.7 to 45.7 s before Twitch dropped the block; F-28 restarted the player after it at 4, and 4 s after each break the playhead had moved 4 s ([finding](findings/2026-12-06-reference-port-runs.md)). Level 2 has no held block (`sim/`).
- Origin: 2026-12-06, the maintainer: bring every improvement of the reference script into Purple and test them.
- Done when: the settings with level 1 tests (TS-849), a logged-in soak with the T-847 measures on the time from the live marker to live segments at the player and the restarts after it, F-38 and F-39 in `docs/feat.md`.
- Tests: TS-849; soak (Firefox 161, logged in)

### T-850 The backup types the reference script added: `site@ps4` at prerolls, `channel_home_live`, `dashboard`
- [x] Status · F-09 · F-42 · F-43 · B-065 · B-067 · done 2026-12-06: F-42 (`ps4PrerollBackup`) puts `site@ps4` first in the default list at prerolls, at the load and at breaks without a roll, F-43 (`homeBackups`) puts `channel_home_live` and `dashboard` after `site`; both on by default, as in the reference script. Open: a measure at prerolls (Purple's own data on these types is from 11 logged-in midrolls, where they had ads as the `web` types did, B-065). Level 3 logged out (Brave): `site@ps4` was asked at every load and had ad segments at the prerolls of L3-01, as every other type did. Logged in, at 6 midrolls on the evening of 2026-12-06 `channel_home_live` and `dashboard` were clean at every one and carried most of the breaks (B-067, [finding](findings/2026-12-06-reference-port-runs.md)), and again at 5 midrolls from 21:45. At 4 logged-in prerolls from 21:45 `site@ps4` listed ad segments at all 11 reads, as did the `web`, `android` and home types; `autoplay~anon` (F-41) or `picture-by-picture` served each from 0.7 to 1.2 s. `site@ps4` has not given a clean preroll in Purple's runs, logged in or out; F-42 was removed on 2026-12-08 (T-862).
- Origin: 2026-12-06, the maintainer: bring every improvement of the reference script into Purple and test them.
- Done when: the settings with level 1 tests (TS-850), soaks with prerolls (logged in and out) on which type each break used.
- Tests: TS-850; soak

### T-851 The page recoveries of the reference script: decoder nudge, post-break wedge, catch-up
- [x] Status · F-15 · F-33 · F-44 · F-45 · F-46 · done 2026-12-06: F-44 (`decoderNudge`), F-45 (`postBreakWedge`) and F-46 (`driftCatchUp`) in the page, on by default as in the reference script; their actions go to the diagnostic log (`restart` with `why` `decoderNudge`, `wedge`, `wedgeReload`) and to `window.__purple.events` with `debug` on (`decoderNudge`, `wedge`, `wedgeReload`, `driftCatchUp`). Level 2 passed with them on (14 of 15, L2-06 has no HEVC on Brave). In the 180 minutes of logged-in soak none acted: the playhead was never still and the picture never froze ([finding](findings/2026-12-06-reference-port-runs.md)). L2-16 injects their cases on the isolated page with a React root like Twitch's: the `<video>` stopped with media ahead inside the break (F-44 moved it 2 s, 2 s later), the frame count still from the break's end (F-45 paused and played 3.7 s later, and reloaded 7.8 s after the end when the count stayed still); the video played on in each. A live break where the player stalls has not come.
- Origin: 2026-12-06, the maintainer: bring every improvement of the reference script into Purple and test them.
- Check: the soaks with the T-847 measures (frozen picture with the playhead moving, playhead still, latency after a break), each setting on and off.
- Done when: the settings with level 1 tests (TS-851), the soaks in a finding.
- Tests: TS-851; soak

### T-852 The page blocks of the reference script: ad requests on video on demand pages, ads outside the player
- [x] Status · F-04 · F-47 · F-48 · done 2026-12-06: F-47 (`vodAdBlock`) answers the `fetch` and XHR requests to `edge.ads.twitch.tv` and `amazon-adsystem.com` from video on demand pages, F-48 (`hideAdOverlays`) hides the stream display ad and the video ads outside the player; both on by default as in the reference script, counted in `window.__purple.events` with `debug` on (`vodAdBlocked`, `adOverlayHidden`). Level 3: F-48 hid the stream display ad wrapper at every load of the soaks and on a video on demand page; on that page (Firefox 161, logged out, 90 s, with and without `vodAdBlock`) the video played with no ad and no ad was asked by `fetch` or XHR, the 2 Amazon requests were iframes; the same on six more channels' videos logged out and logged in. Level 2 (L2-19): on the isolated page moved to `/videos/<id>` and `/<channel>/v/<id>`, the page's `fetch` and XHR requests to `edge.ads.twitch.tv` and `amazon-adsystem.com` were answered in the page (F-47 alone with `blockCsai` off: 8 of 8), none reached `sim/` or the network; on the page's own path and with `vodAdBlock` off they went out ([finding](findings/2026-12-06-reference-port-runs.md)). Open: a video on demand page on twitch.tv with an ad request for F-47; none on 13 loads.
- Origin: 2026-12-06, the maintainer: bring every improvement of the reference script into Purple and test them.
- Done when: the settings with level 1 tests (TS-852), the level 3 checks in a finding.
- Tests: TS-852; L2-19; level 3

### T-853 The playlist and page details of the reference script: ad slot markers, ad URLs, native-looking hooks, backup timeout
- [x] Status · F-29 · F-49 · F-50 · F-51 · F-52 · done 2026-12-06: F-49 (`stripAdSlotMarkers`) removes the `twitch-maf-ad` `DATERANGE` from the playlist given to the player, F-50 (`scrubAdUrls`) empties the ad's URLs and verifications, F-51 (`maskHooks`) makes Purple's page hooks answer `toString` as native functions, F-52 (`backupFetchTimeout`) aborts a backup playlist request after 8 s; on by default as in the reference script. A `MARKED_LIVE` playlist no longer comes out identical: rule 3 read as the marker being part of the ad. Level 3, logged in: at 33 `twitch-maf-ad` slots on 3 channels the page made no `edge.ads.twitch.tv` request, showed no ad overlay and kept one `<video>` playing (without Purple each slot had 1 to 4 requests, B-033); L3-08 passed in both modes ([finding](findings/2026-12-06-reference-port-runs.md)). Controls from 21:45, logged in: with `stripAdSlotMarkers` off (13 slots, the marker given to the player whole, `scrubAdUrls` off at 6 of them) the page made no `edge.ads.twitch.tv` request either, so the 0 requests are not F-49's or F-50's doing in these runs (Q-019); the `twitch-maf-ad` marker carries no `X-TV-TWITCH-AD-…-URL` for F-50 to rewrite. The ad format that shrinks the stream did not show with the marker given (no ad overlay, one `<video>`), and one picture freeze of 3 s came 7.6 s into one of those 13 slots. From 23:05, without Purple (record mode) on Firefox 161 logged in and out and on Brave 156 logged out, the page made no `edge.ads.twitch.tv` request at 13 slots either (Q-019, [controls](findings/2026-12-06-reference-port-runs.md#q-019-controls)).
- Origin: 2026-12-06, the maintainer: bring every improvement of the reference script into Purple and test them.
- Done when: the settings with level 1 tests (TS-853), the level 3 check in a finding.
- Tests: TS-853; level 3

### T-854 Autoplay first at the break after one only autoplay served (the reference script's `FastAutoplayFirstTry`)
- [x] Status · F-09 · F-53 · B-065 · done 2026-12-06: `fast-autoplay.ts` keeps, per worker, whether the last break was served only by an autoplay type after 4 or more other types had ads; the next break reads the autoplay types first, a break served by another type brings the normal order back, every 5th break read autoplay first uses the normal order once. On by default with `lowQualityFallback`, as in the reference script. In the soaks of 21:45 two logged-in prerolls were served only by `autoplay~anon` after 11 types had ads, each followed by a channel change (a new worker), so it did not act. On twitch.tv with fake breaks (`soak.py --fake-backup-ads --fake-backup-clean autoplay`, Firefox 161, logged out, 36 windows on 2 channels): after a break only autoplay served, the next ones read the autoplay types first and were served in 0.2 to 1.7 s; a break another type served brought the normal order back; after 5 served that way the sixth used the normal order once and the next armed again ([finding](findings/2026-12-06-reference-port-runs.md#fake-breaks-on-twitchtv-for-f-53-to-f-55)). On real breaks (2026-12-07, Firefox 161 logged in, the web backup types only): 8 stitched midrolls in a row on one channel served only by `autoplay~anon`; midrolls 2 to 6 and 8 read it first and had it 0.2 to 0.5 s after the stitched start, midroll 7 (after 5) read the normal order once; 0 ad segments to the player ([finding](findings/2026-12-06-reference-port-runs.md#f-53-on-real-stitched-breaks-logged-in)).
- Origin: 2026-12-06, the maintainer's goal: every improvement of the reference script in Purple, tested.
- Done when: the setting with level 1 tests (TS-854), a soak with two breaks in a row where only autoplay is clean, in a finding.
- Tests: TS-854; soak (Firefox 161, logged in)

### T-855 Reload the player after polls with only blank segments (the reference script's `EarlyReloadPollThreshold`)
- [x] Status · F-14 · F-15 · F-54 · B-065 · done 2026-12-06: `early-reload.ts` counts the polls in a row whose playlist given to the player lists only blank segments; at 3 (`earlyReloadPolls`), when a backup type gave no backup for another reason than ads at that poll, the worker posts `reload` and an `earlyReload` event; not when every type had ads, not within 3 s of another reload, at most one per ad of the pod. L2-17 (a preroll on every token, `embed` with a server error): one reload after 3 polls with only blank segments, none at the new session's preroll, the video playing at the end. On twitch.tv with fake breaks (`soak.py --fake-backup-ads --fake-fail embed`, Firefox 161, logged out): a reload 3.2 to 4.5 s into each of 6 windows and a second one each, as the channel's own preroll had a pod of 2; each new session started with its own stitched break (B-045), the player got blank segments and no segment of a stitched range ([finding](findings/2026-12-06-reference-port-runs.md#fake-breaks-on-twitchtv-for-f-53-to-f-55)).
- Origin: 2026-12-06, the maintainer's goal: every improvement of the reference script in Purple, tested.
- Done when: the setting with level 1 tests (TS-855), a level 2 or 3 run where the reload comes and the player plays after it, in a finding.
- Tests: TS-855; level 2 or 3

### T-856 The player's saved settings and its sound kept across Purple's reload
- [x] Status · F-15 · F-45 · F-54 · F-55 · done 2026-12-06: `mute-restore.ts` reads the player's saved keys before Purple's reload, writes them back 3 s later and unmutes a `<video>` the player muted (not one the viewer muted, not in a page without user activation), and again at 5.5 s unless the viewer paused. `player-reload.ts` writes `video-quality` only over a fixed quality (the reference script's issue #342). On by default (`restoreMuteAfterReload`). L2-17: the player with sound, muted by itself 1 s after Purple's reload, had its sound back 3 s after the reload; `video-quality` stayed Auto. On twitch.tv (Firefox 161, a key pressed in the page, the player unmuted, `soak.py --sound`): across 12 F-54 reloads the `<video>` kept its sound at every sample and Twitch's player never muted itself, so F-55 gave nothing back; the same over 18 more reloads on Brave 156 with headless Chromium's autoplay policy and the desktop one, and over 13 on Firefox with audible autoplay blocked (the player started muted, the viewer's key gave it sound) ([finding](findings/2026-12-06-reference-port-runs.md#fake-breaks-on-twitchtv-for-f-53-to-f-55)). Open: a reload on twitch.tv after which Twitch's player comes back muted.
- Origin: 2026-12-06, the maintainer's goal: every improvement of the reference script in Purple, tested.
- Done when: the setting with level 1 tests (TS-856), a level 3 reload with sound in a finding.
- Tests: TS-856; level 3

### T-857 `window.Worker` kept as Purple's against a later Twitch worker hook (the reference script's `reinsertWorkers`)
- [x] Status · F-31 · F-56 · done 2026-12-06: `worker-guard.ts` makes `window.Worker` a getter and setter after Purple's hook; a class built on Purple's is taken, TwitchNoSub's is put on top of Purple's, another class whose source names Twitch is refused. A `workerGuard` event; F-31's check counts a class built on Purple's as kept. On by default (`guardWorker`). L2-18: TwitchNoSub's class assigned after Purple's was reinserted and the player's worker ran Purple through it, another class naming Twitch was refused, and with `guardWorker` off it was taken and the worker ran without Purple; with TwitchNoSub's own `app.js` loaded after or before Purple's bundle the player's worker ran Purple's code and imported TwitchNoSub's worker patch ([finding](findings/2026-12-06-reference-port-runs.md)).
- Origin: 2026-12-06, the maintainer's goal: every improvement of the reference script in Purple, tested.
- Done when: the setting with level 1 tests (TS-857), a level 2 run with a second worker hook assigned after Purple's, in a finding.
- Tests: TS-857; level 2

### T-858 The player played again after a pause the viewer did not make (the reference script)
- [x] Status · F-15 · F-55 · F-57 · F-58 · done 2026-12-07: `play-resume.ts` plays the Twitch player's `<video>` 3 s after Purple's reload when it is still paused and the viewer has not paused it, back in a visible page when it played as the page went hidden and is paused now (F-57, `resumePausedPlayer`), and in a hidden page after a pause that is not Purple's, with retries, the third pause in one hidden period left as the viewer's (F-58, `backgroundResume`). A pause while Twitch's player says it is buffering and not paused is not the viewer's, in F-57, F-58 and F-55's backstop. Both on by default. The play goes to the `<video>`, which Twitch's player answers with a pause at once and a play through its core; a pause up to 250 ms after Purple's play is that answer. L2-20 passed (Brave 156, 34 checks). On twitch.tv (Brave 156 and Firefox 161, logged out): the player paused by its own `pause()` in a hidden page stayed paused there with and without Purple (its core plays only once the page is visible; F-58's plays were each answered with a pause), and back in the visible page it played with Purple (F-57, 0.3 to 0.7 s) and stayed paused without; a pause in the visible page stayed. After 4 F-54 reloads on twitch.tv (Brave, the desktop autoplay policy) F-57 played the `<video>` 3 s after each ([finding](findings/2026-12-06-reference-port-runs.md#the-reference-scripts-resumes-f-57-f-58)).
- Origin: 2026-12-07: four releases of the reference script came out during the maintainer's goal (every improvement of the reference script in Purple, tested); the post-reload and tab-focus resumes had not been brought.
- Done when: the settings with level 1 tests (TS-858), a level 2 run of each resume and its control, a level 3 run on twitch.tv in a finding.
- Tests: TS-858; L2-20; level 3

### T-859 A logged-out page counted as logged in by F-41
- [x] Status · F-05 · F-41 · done 2026-12-07: logged out, twitch.tv's `PlaybackAccessToken` request carries `Authorization: undefined` (1 of the page's 30 GQL requests on one load, the rest carry none), the request whose headers Purple keeps (F-05); F-41 took any non-empty value for a login, so a logged-out page read `autoplay~anon` before `autoplay` at every break (14 reads at the 4 logged-out midrolls of the full round, all with ads, as `autoplay`'s). Only a value with a token after its scheme (`OAuth <token>`) is a login now (`isLogin` in `player.ts`); `undefined`, `null`, empty and a scheme alone are not ([finding](findings/2026-12-07-full-round.md#the-pages-gql-authorization-when-not-logged-in)).
- Origin: 2026-12-07, the full measurement round the maintainer asked for: `autoplay~anon` read in the logged-out soaks.
- Done when: a failing level 1 test that reproduces it, the fix, the probe in a finding.
- Tests: TS-848; `docs/findings/probes/gql_auth_probe.py`

### T-860 Logged-out midrolls served by the home types behind the page's playlist
- [ ] Status · F-14 · F-25 · F-28 · F-37 · F-43 · E5: at the two logged-out stitched midrolls on Brave in the full round, only `channel_home_live` and `dashboard` had live segments, each in turn behind the page's playlist and with ads at other reads: 5 and 6 player restarts per break, 2 to 3 s at 360p or 480p at 4 and 6 of them, the `<video>` paused 6 and 15 s in all, 22 ad segments the player asked answered blank, none from the network. On Firefox logged out, 3 restarts per midroll. Logged in, the same two types were clean at 10 of 11 midrolls with `picture-by-picture` next to them, and no restart came from them ([finding](findings/2026-12-07-full-round.md#logged-out-midrolls-on-brave)).
- Origin: 2026-12-07, the full measurement round the maintainer asked for.
- What to check: how far behind each home type was at each read (B-048), whether holding the first type that served (instead of moving to the other when it falls behind) gives fewer restarts, whether the merge (E5) of both covers the page's window; the same channels logged out on Firefox.
- Done when: the cause written down (server behavior B-xxx or a Purple change with its task), with a soak that measures the restarts per logged-out midroll before and after.
- Tests: level 3 soaks logged out (`soak_report.py` restarts per break)

### T-861 L3-11 without a reload at the end of a preroll
- [x] Status · F-15 · F-38 · done 2026-12-07: in the full round L3-11 failed with a preroll that ended 61 s before the end of the watch and no `reloadRequested`. F-38 releases a break's held ad block, and a released break ends without F-15's reload, as designed (the reference script's EarlyReleaseSkipReload; level 1: `early-release.spec.ts`). The failing run kept no event but the reload ones; in seven reruns one preroll had an `earlyRelease` 49 `adDetected` in. L3-11 now records each Purple event's count and checks a released break for no `reloadRequested`, the reload otherwise. One rerun failed `video playing at the end` at 1.1 s after a player restart inside a preroll (the check compares the time with 3 samples before) ([finding](findings/2026-12-07-full-round.md#level-3-scripted-scenarios)).
- Origin: 2026-12-07, the full measurement round the maintainer asked for.
- Done when: the scenario checks a released break; the cause of the failing run written down.
- Tests: L3-11

### T-862 `site@ps4` out of the backup types (F-42)
- [x] Status · F-42 · done 2026-12-08: F-42 and its setting `ps4PrerollBackup` are gone: no `site@ps4` in the backup list, at prerolls, at the load or at midrolls. It listed ad segments at every preroll Purple measured, logged out (L3-01, 2026-12-06) and logged in (4 prerolls from 21:45 on 2026-12-06, 11 reads), and the reference script removed it too. `backupPlayerTypes` and `prewarmBackups` no longer take the break's roll, which only F-42 read.
- Origin: 2026-12-08, the maintainer: "pode remover o site@ps4".
- Done when: a failing level 1 test (no `site@ps4` asked at the load or at a preroll), then the removal, the setting out of the content script's keys and the diagnostic log's defaults.
- Tests: TS-862

### T-863 The backups already found with ads read again when no type is clean (F-59)
- [x] Status · F-09 · F-10 · F-23 · F-25 · F-38 · F-40 · F-59 · level 1 done 2026-12-08: `recheckHeldBackups` keeps per full-quality type the first backup of the break whose playlist had ads; at a poll where no type gives a clean playlist, up to 4 of them whose types were not read at that poll are read again on their media playlist (3 s each, at once), with no token request. One is served after two reads in a row without ads whose newest segment moved; its type leaves F-10's skip, its server goes first and F-10 pins it. Off in the replay of `player.qnt` (the model has neither F-40 nor F-59). L2-21 (2026-12-08, Brave 156): with it on the first clean backup came 10.0 s after the first poll with ads, from the recheck; off, 10.8 s through F-10's skip; 13 token requests either way ([finding](findings/2026-12-08-held-backup-recheck.md)). Level 3 (2026-12-08 23:46 to 00:45, Brave 156, logged out, one soak on and one off on two channels): 146 recheck rounds at 8 midrolls, no held backup served (B-070); still 100 s with it, 120 s without, on different channels. Off by default on 2026-12-09 after the level 3 soaks, then on by default again the same day, the maintainer's call, next to F-60: a kept session read with ads at a reload is read again by F-59 while F-10 leaves its type out. L2-21 turns it on in its settings.
- Origin: 2026-12-08, the maintainer: bring the reference script's held-session recheck (every replacement stream with its own ad: the ones already opened are read again instead of asking new ones).
- Done when: the setting with level 1 tests (TS-863); a level 2 run where every backup type has ads and one held backup's ad ends before the page's (`sim/`), with it on and off; level 3 soaks where every type had ads (logged out on Brave, T-860's breaks), counting `heldRecheck`, `heldBackupServed` and the seconds at 360p or blank; in a finding.
- Tests: TS-863; L2-21; level 3

### T-864 Breaks of 8 to 16 minutes after blank segments in a viewer's 2.8.1 log
- [x] Status · F-14 · F-31 · F-37 · done 2026-12-09, closed by the maintainer: the likely cause is another Twitch ad blocker running next to Purple on the viewer's machine (`conflict what=worker when=after` at every load: a script wrapped the page's `Worker` after Purple's bundle); the long breaks were not reproduced with Purple alone at any level, and the open checks below were not run. A viewer's log (Purple 2.8.1 from Firefox Add-ons, Firefox 161 on macOS, settings at their defaults, `/channel-br`, 2026-12-08) has three stitched midrolls where all 9 types had ads, with `breakEnd` at 475, 920 and 991 s, back to back from 18:01:53 to 18:46: each ended 2 to 3 s before the next started (the first 167 ms after a quality change), with 52, 10 and 23 segments blanked, `restart afterBlank` at each end and `conflict what=worker when=after` at every load. Not reproduced on 2026-12-08: 40 fake breaks with no clean backup (2.8.1 and main, the tab in front and hidden) and a real preroll where every type had ads (2.8.1, logged out) ended at the first playlist without ad segments; the player polled every 3.7 s at most and played again after F-37's restart. The picture stands through a break with no clean backup (F-14), and on `/channel-br` a stitched midroll comes every 8 minutes with 3.5 minutes of ad segments (B-069). The channel ended its stream at 22:55, before a midroll with no clean backup was recorded. Levels 1 and 2 on 2026-12-09: the recorded playlists of the page, poll by poll through the worker of 2.8.1 and of main with every backup type answering ads, end each break at the first poll without ad segments or markers, a `twitch-maf-ad` slot next to a midroll joined to it, no break across two midrolls; TS-864 gives the worker the channel's midroll (B-069) and passes on both; in `sim/` (`grow`, `holdMs`, `sharedBreaks`) the IVS player on Brave asked for its playlist every 2 s through that midroll with no clean backup, the video still for the 229 s of the pod and the hold and playing 3 s after the release, on both bundles (L2-23). The viewer's breaks need a player that stopped asking for its playlist, not tested on Firefox through a break this long ([finding](findings/2026-12-08-blank-breaks-channel-br.md)).
- Origin: 2026-12-08, a viewer's diagnostic log the maintainer received ("the screen goes black the whole time").
- What to check: Firefox through a break of blank segments as long as the channel's (level 3, fake breaks of 240 s, 2.8.1 and main): whether the player stops asking for its playlist; a midroll with no clean backup on `/channel-br` with 2.8.1, logged out, `--debug --all-playlists`. The script that wrapped the viewer's `Worker` (the viewer's extension list). The diagnostic log's `blanked` counting a held block twice (`blankInserted 16` at two polls of 2.8.1's preroll).
- Done when: the cause written down (a Purple fix task with a failing level 1 test, or a server behavior B-xxx).
- Tests: TS-864; L2-22, L2-23; level 3 soaks (`e2e/soak.py --hide-in-breaks`, `docs/findings/probes/blank_break_probe.py`)

### T-865 Backup sessions kept across a page reload (F-60)
- [x] Status · F-09 · F-22 · F-40 · F-60 · done 2026-12-09: a token asked while the page's playlist is in a break is a new session with its own ad (logged out, 0 of 442 at a load and 0 of 153 on the same page; a kept token asked for a new master the same, 0 of 289), and a reload often starts a break on the page (17 of 32 logged out, B-045). A backup session (its media playlist URL) that was clean before the reload stayed clean through it (62 of 62 logged in, 269 of 320 logged out) (B-068, [finding](findings/2026-12-08-backup-sessions-across-reload.md)). The maintainer decided on 2026-12-09 to keep the clean backup sessions across a reload: F-60 (`keepBackupSessions`, default on) keeps per type the session read without ads last, else the oldest (a session's own preroll runs on its clock, its playlist with no ad segment 54 to 65 s after its first read, B-071), in the extension's storage through the content script (the userscript: the tab's `sessionStorage`), and the next page's worker reads them before asking a token; a kept session not read yet is not replaced by a new master of its type. URLs answered for 95 minutes; a session unread for 20 minutes or more often began a new preroll, none up to 10, so `KEPT_MAX_AGE_MS` stays 10 minutes (B-071). Level 3, logged out, reloads 25 s apart on 8 channels: 27 of 30 and 19 of 28 reloads in a break served from the first poll with ads, 0 of 30 and 0 of 28 without F-60 ([finding](findings/2026-12-09-kept-backup-sessions.md)).
- Origin: 2026-12-08, the viewer's log of T-864 (a preroll given by `picture-by-picture` at the first load, every type with ads at the next three loads 25 to 34 s apart). The maintainer asked whether this is the server's doing, and to measure it with the tokens kept across the reload as well as discarded, in every combination.
- What to check: how long a kept session's media playlist URL keeps answering, read without a break and after it was left unread (`docs/findings/probes/session_lifetime_probe.py`, logged in and out, up to 90 minutes; `KEPT_MAX_AGE_MS` is 10 minutes until then); reloads at prerolls with F-60 on and off (`docs/findings/probes/reload_kept_probe.py`, Firefox 161, logged out).
- Done when: the lifetime measured and `KEPT_MAX_AGE_MS` set from it; L2-24 passes; the level 3 reloads compared on and off. Done.
- Tests: TS-865a to TS-865d; L2-24 (sim/ `tokensInBreak`, B-068), passed on Brave 158 on 2026-12-09 (defaults: the second page served by a kept session, no blank segment, one token request, the page's; off: 109 token requests, every session inside the break, blank segments); `docs/findings/probes/reload_tokens_probe.py`, `session_lifetime_probe.py`, `reload_kept_probe.py`

### T-866 Backup tokens asked through a break with no clean backup
- [x] Status · F-09 · F-10 · F-40 · F-59 · F-61 · done 2026-12-10: F-61 (`breakTokenIntervalMs`, default 30 s): a type whose backups listed ads gets a new token at most once every 30 s, its masters read again in between (F-10, F-59), the first one kept through its ads (F-40); a type with no master or a failed playlist, and every type with `holdBackupTokens` off, still get one at once. Decided from the data at hand: a token asked inside a break lists ads (B-068), and at the midrolls of T-867 the tokens asked at a break's start listed ads until the page's ended. Level 1 (TS-866); L2-23 and the rate on twitch.tv not run. Through L2-23's midroll (3.8 minutes with no clean backup, `sim/`), 2.8.1 asked 360 backup tokens and main 451 in the run of 355 s, 227 s of it in the break, the only time with no clean backup: every type left out by F-10 for 5 s after its ads is asked again with a new token. Logged out, a token asked while the page is in a break lists ads (B-068, 0 of 442). On twitch.tv the same rate would go on for the 3.5 minutes of each midroll of `/channel-br` (B-069) ([finding](findings/2026-12-08-blank-breaks-channel-br.md)).
- Origin: 2026-12-09, the level 2 runs of T-864.
- What to check: how many tokens Purple asks through a real midroll with no clean backup (level 3, `--debug`), and whether Twitch answers them all (status, integrity); whether asking fewer once every type had ads in the break loses a clean backup that B-064 or B-067 would give.
- Done when: the rate measured on twitch.tv and a decision (a cap or a longer F-10 window inside a break, behind a setting) with level 1 tests.
- Tests: L2-23 (`backupTokens` in the details); level 3

### T-867 Backup masters left unread 20 minutes or more begin a new preroll
- [x] Status · F-19 · F-22 · F-40 · F-60 · done 2026-12-10, closed by the maintainer: at midrolls, stored masters left unread 19 to 21 minutes listed the midroll every session listed and no preroll of their own (`/channel-be`, `embed`, `popout` and `site@android`: logged out 51 of 51, logged in 27 of 27), their ads ending with the page's; B-071's new prerolls were at reads outside a break; no change to Purple; gaps of 40 minutes or more before a midroll not measured ([finding](findings/2026-12-09-idle-backup-masters.md)). A backup session left unread for 20 minutes or more, read again, often began a new preroll (logged out 14 of 16 reads at 20 to 90 minutes, logged in 4 of 12), none up to 10 minutes (B-071). F-22's masters from the load and F-19's stay stored until they fail or show ads (T-410), so the first read of one at a midroll half an hour later may find a preroll of its own where a session read all along is clean
- Origin: 2026-12-09, the session lifetime probe of T-865.
- What to check: at level 3, how old the stored backup masters are at each midroll's first backup read, and how often one older than 20 minutes lists a preroll (ad segments numbered from 0) where a newer one does not; whether a session read every few minutes keeps clean (the steady sessions of B-071 were read every 20 s).
- Done when: measured on twitch.tv (logged in and out), and a decision (masters older than a limit asked again outside breaks, or read now and then, behind a setting) with level 1 tests.
- Tests: `docs/findings/probes/session_lifetime_probe.py`; level 3

### T-868 Error #4000 on Brave 158 (#116)
- [ ] Status · open: a viewer reports Twitch's player error #4000 ("this video is unavailable or not supported in your browser") on 2.8.1, Brave 158, on `/channel-bx`, with no Purple log and no OS named. The channel was offline when its master was read on 2026-12-09 22:00 UTC (usher 404), so its codecs are not known. On 2026-12-10, 04:00 UTC, 252 live channels read logged out (`site`/`web`, `supported_codecs=av1,h265,h264`) listed AVC only, with no HEVC or AV1 variant listed or left out; on Brave the IVS player's error for an HEVC-only master is `ErrorNotSupported`, "No playable format" (L2-06) ([finding](findings/2026-12-10-error-4000-codecs.md)).
- Origin: 2026-12-09, issue #116.
- What to check: the codecs of the channel's master when it is live (`supported_codecs` with and without `av1,h265`), against #105 (HEVC); whether Brave's own Twitch scriptlet (Shields, the Brave Twitch list) runs next to Purple on that page; whether Purple ever hands the player a backup whose codec or container differs from the page's (TS against fMP4, H.264 against HEVC); the viewer's Purple log.
- Done when: the cause written down (a Purple fix task with a failing level 1 test, a server behavior B-xxx, or a cause outside Purple).
- Tests: level 3 on Brave on a live channel (any channel; one whose master lists HEVC or AV1 for the codec checks)

### T-869 Requests that give a playlist without ads in a break, and whether the volume of tokens brings more ads
- [x] Status · F-09 · F-40 · F-41 · F-61 · F-62 · F-63 · B-065 · B-067 · B-068 · B-071 · B-072 · B-073 · B-074 · done 2026-12-10, parts 1 to 6 (03:00 to 22:21). Finding: `docs/findings/2026-12-10-free-streams.md`. Tokens: 978 of 978 named `show_ads` and `server_ads`, in every combination. In breaks, logged out, no backup combination was clean through every break; the live archive was (F-62, T-870). Volume: bursts of up to 150 tokens did not raise the share of sessions with a preroll of their own (B-073); an effect per address or account over days is not separated (Q-010). While the page lists its preroll, every new session from the address for the channel lists ads, with the Client-ID alone too (B-074). At the load, the page's token asked as `embed` without the device id headers had no preroll in 26 of 26 loads on channels with one at every load (B-074): T-871.
- Origin: 2026-12-10, the maintainer: whether the ads a viewer gets bring more ads, and every combination of requests that may give ad-free playlists (backups, other calls, picture-by-picture).
- What to check: per combination (type, platform, header set, Client-ID, backend, usher path and parameters), the share of reads without ad segments while the page lists ads: steady sessions, pools asked before the break, tokens asked in it; every variant of a session (audio only included); the channel's archive being recorded. The volume: own prerolls of probe tokens asked once a minute before, during and after bursts of 150 tokens; fresh-profile prerolls per load through the three phases.
- Done when: a finding with the clean shares per combination, logged in and out, on Firefox and Brave, and the volume answer (with what one machine and one IP cannot separate); a Purple task for any combination that gives clean playlists in breaks.
- Tests: level 3 (`free_stream_probe.py`); level 1 and 2 for any Purple change that follows

### T-870 The live archive through breaks no backup serves (F-62)
- [x] Status · F-14 · F-59 · F-62 · B-072 · T-869 · level 1 done 2026-12-10: F-62 (`archiveFallback`, `archiveRestart`, default on); level 2 done 2026-12-10: L2-25 passed on Brave 158 (the archive through a 60 s break, still 0 s; the control with `archiveFallback` off: still 58 s, 30 blank segments); level 3 done 2026-12-10 (55 loads, logged out and logged in): 13 of 13 breaks where the archive was found were served by it from the switch to the break's end (Firefox 161: 11, Brave 158: 2), the video still at most 2 s in a row on it, a restart out of it and the live stream after it every time; blank control: still 31 to 91 s; one channel's archive master answered 403 (blank segments). Logged in, 1 break in 12 loads, served by a clean `picture-by-picture` backup: the archive behind the backups was not reached logged in. Finding: `docs/findings/2026-12-10-archive-fallback.md`.
- Origin: 2026-12-10, T-869: the archive Twitch records during a live broadcast lists no stitched ad and shares the live stream's timestamps (B-072).
- What to check: through a break with no clean backup, the player plays the archive (time and frames move, no stall, no player error) and goes back to the live stream at the end of the break; the same at a preroll on a load; logged in, and on Brave; how often the archive serves a break with the default backup chain in front of it.
- Done when: level 1 tests of the archive's lookup, window and numbering, the restarts and the settings; level 3 runs on Firefox and Brave with breaks served by the archive from start to end; a sim/ scenario that serves an archive (level 2).
- Tests: TS-870; L2-25 (sim/ `archive`, B-072); level 3 (`docs/findings/probes/archive_fallback_probe.py`)

### T-871 The page's token as `embed` without the device id, logged out (F-63)
- [x] Status · F-12 · F-63 · B-074 · Q-020 · T-869 · T-872 · done 2026-12-11: F-63 (`embedPageToken`, default on), TS-871. Level 3 (finding, part 7; Firefox 161 and Brave 158, logged out, 4 channels per browser with a preroll at every load): with F-63 no load had a preroll (82 of 82) and every one started within 5 s; with 2.9.0, 79 of 79 had one, and Firefox started none of its 35 in the 60 s watched (their prerolls lasted longer, T-872); this tree with F-63 off started 6 of 12 on Firefox (all on the archive) and 14 of 16 on Brave. Logged in, no load had a preroll in any variant (104 loads, no Purple): F-63 stays logged out only (Q-020).
- Origin: 2026-12-10, T-869 part 6: logged out, the page's token asked as `embed` without `X-Device-Id` and `Device-ID` gave no preroll in 26 of 26 loads on 8 channels with a preroll at every load (B-074).
- What to check: with Purple, logged out, loads on channels with a preroll at every load start without a preroll and play; midrolls are still handled by the backups and the archive; logged in, what the same request gives (Q-020) before F-63 covers it.
- Done when: level 1 tests of the hook and the setting; a level 3 run with Purple on Firefox and Brave, logged out, comparing `embedPageToken` on and off.
- Tests: TS-871; level 3 (`docs/findings/probes/free_stream_probe.py pagetoken`, then with the Purple build)

### T-872 The player not started after F-37's restart at the end of a preroll
- [x] Status · F-14 · F-37 · F-62 · T-871 · done 2026-12-11: not Purple's. With no clean backup and no archive, a load stays black for the whole preroll (44 to 69 s on the channels measured) and starts when it ends, on Firefox and on Brave (14 of 14 loads with a preroll on Firefox, parts 7 and 8). The Brave channel whose loads did not start after F-37's restart did not start either in 8 loads without a preroll and in 3 loads without Purple (headless Brave). A page change that left out Purple's pause while the `<video>` had nothing loaded was tried and taken out (finding, part 8).
- Origin: T-871's level 3 runs.
- Tests: level 3 (`page_token_purple_probe.py --arms curoff curoff64off --seconds 180`)

### T-873 Whether F-63 still removes prerolls, over days and on more addresses
- [ ] Status · F-63 · B-074 · Q-020 · seen 2026-12-11 (finding `2026-12-10-free-streams.md`, parts 10 and 12): the `embed` token without the device id had no preroll on 16 of 17 channels until 04:52, then a preroll at 7 of 7 loads from 05:35 on a channel where it had had none; `frontpage` without the device id had none there (0 of 7). Every test ran from one address. At 06:05 to 06:35 on four other channels: `embed` without the device id 9 of 53 loads with a preroll, `frontpage` without it 17 of 51, as the page asks 44 of 54 (part 13). Hourly from 06:38 to 11:48 (part 14): each channel kept its share all six hours (part 6 channel 1 at 41 of 42 loads with a preroll, the three others at 15 of 123, as the page asks 177 of 180).
- Origin: T-871's runs.
- What to check: the page token variants of part 12 on the same channels at other hours and days, from this address and from another one (Q-010), logged out and on an account that gets ads (Q-020).
- 2026-12-11 (T-874): 60 channels by broadcaster status, logged out and in, three addresses: outside B-075's runs `embed` without the device id had a preroll at 0 of 221 loads from home and 2 of 52 from another network; /channel-bl had one at home and none from the other network in the same hour (B-076). Inside a run every request had one. In the evening (20:14 to 22:42, 30 other channels) 5 of 32 outside runs, three of them between 20:41 and 20:55.
- Done when: a finding with the share of loads without a preroll per variant over at least three days; a change to F-63 (another type, or a setting for it) if the share drops.
- Tests: level 3 (`free_stream_probe.py pagetoken --variants r12`)

### T-874 Ad census across live channels by broadcaster status; the page token as `embed` without the device id logged in (F-64)
- [x] Status · F-63 · F-64 · B-075 · B-076 · B-077 · Q-010 · Q-020 · done 2026-12-11: finding `2026-12-11-ad-census.md`. 60 channels (20 partners, 20 affiliates, 20 with neither status, from 2030 live ones) and 30 more on a second machine, logged out and logged in on a second account, from home and two other addresses, 13:31 to 18:10. Prerolls at the load: outside B-075's runs, `embed` without the device id had none in 221 loads (logged in 0 of 114); in a run every request had one (253 of 253, 19 channels). Evening round (20:12 to 22:43, 66 new channels): `embed` without the device id had a preroll at 5 of 32 logged-out loads outside runs; Purple logged in with F-64 had one in the page's playlist at 9 of 169 loads, 2.9.0 at 14 of 168. Midrolls, three rounds: the archive 43 of 43 breaks; logged in, the android, ios and `picture-by-picture` types with the login 26 of 27 (19 channels); logged out no backup served 35 of 44 (18 of 20 channels). F-64 (`embedPageTokenLoggedIn`, default on), TS-874.
- Origin: T-873; the maintainer's request to test across Twitch by broadcaster status.
- Done when: the finding's tables per group, login state and request; the best request per case; each that worked in Purple behind a setting or a task; docs/server updated.
- Tests: TS-874; level 3 (`ad_census_probe.py`, `free_stream_probe.py pagetoken --variants census`, `watch --breaks 3`)

### T-875 `site@ios` as a backup type
- [ ] Status · F-35 · B-077 · seen 2026-12-11 (finding `2026-12-11-ad-census.md`, midrolls): logged in, `site@ios` with the login listed no ad through 26 of 27 midrolls, the same breaks `site@android` (already a backup, F-35) served. Not added: in every break measured it served what `site@android` served, so no break was found that it would add; its renditions were not read.
- Origin: T-874.
- What to check: logged in, breaks where `site@android` lists ads and `site@ios` does not; the renditions its master lists.
- Done when: such breaks are found (then `site@ios` after `site@android` behind `androidBackups` or its own setting, with tests), or the task is closed with the count of breaks where both matched.
- Tests: level 3 (`free_stream_probe.py watch --profile login2-copy`)

### T-876 Audio desync after midrolls served by the home types, on 2.10.0 (#114)
- [ ] Status · F-25 · F-28 · F-38 · F-43 · T-860 · open: reproduced on Firefox with Purple's restarts off, not with its defaults ([finding](findings/2026-12-26-desync-after-home-backups.md)). A viewer's log (Firefox 162 on Windows, TS, 1080p60): two stitched midrolls on `/channel-cu`, each served to its end by `channel_home_live` or `dashboard`, then F-28's restart (`segmentRepeat`, 1) at F-38's release; 2 s later the audio's buffered end was 0.04 s after the video's in the first and 0.58 s before it in the second; a new `load` 19 s after each. 2026-12-26, Firefox 162 on Linux, 60 restarts at breaks written in the log's shape and at Twitch's own, `homeBackups` on and off: the picture within 0.04 s of the sound after every one, by the media's own timestamps; the audio output's clock right too. The home types serve the same files as the others (B-078) and the stream's own tracks are in step through the log's minutes.
- Origin: issue #114, a second viewer's comment of 2026-12-24.
- Lead, the maintainer, 2026-12-26: Firefox handles Twitch's stream differently. There, and never on Chromium, the sound came apart from the picture when a `.ts` of another flow of the same stream came in after the stitching. Confirmed the same day, Firefox 162 and Brave 158 side by side, by the sound the browser plays (`av_heard_probe.py`): with Purple's restarts off, the live segment that comes again at a break's end leaves Firefox's picture 1.8 s behind the sound (3.8 s after two breaks), Brave in step. With the defaults F-28's restart keeps both in step, so how the viewer's player got one is open.
- Fix to compare: T-881, the stitch marked with an `EXT-X-DISCONTINUITY` in place of the restart, behind `markStitches`, on by default. With another flow of the stream at every playlist Firefox and Brave stayed in step with it; with the restarts of today Firefox did not when the flows numbered the stream differently inside the break (the first desync here with Purple's defaults).
- What to check: Firefox on Windows. A new log from a build with T-877 and T-878: `avsync moment=again` says whether the tracks stay apart, `moment=backup` whether they part inside the break.
- Turned down by the maintainer, 2026-12-26: the page's playlist renumbered for the rest of the load in place of F-28's pause and play at the end of a midroll. Playlists without ads stay as Twitch sent them (rule 3).
- Done when: the cause is in the finding, with a fix that has a failing test first if it is Purple's.
- Tests: `av_content_probe.py` (Firefox), level 1 once the path is known

### T-877 Backup types and the live archive missing from the diagnostic log
- [x] Status · F-31 · F-35 · F-41 · F-43 · F-62 · done 2026-12-26: Purple's, in the log only (no effect on blocking). The log's list of backup types did not have `channel_home_live`, `dashboard` and `autoplay~anon`, so a break one of them served had no `backupTry` line for it and no `backup` on `breakEnd`, and their failed requests no name; F-62's events had no line. Now every type Purple asks by default is named, a break the archive served says `backup=archive`, and its restarts are `restart why=archiveIn` and `archiveOut`.
- Origin: T-876's log.
- Done when: a test asks the log for every type of `backupPlayerTypes()`.
- Tests: TS-877

### T-878 `avsync` after each change of source, and again 10 s after a reading over 0.5 s
- [x] Status · F-31 · done 2026-12-26, the maintainer's decision: in T-876's log the one reading inside each break came before the backup that served it to its end, and the -0.58 s after a restart was not read again before the next load. Now `avsync moment=backup` 2 s after another source serves the break (once per source a break) and `moment=again` 10 s after a reading over 0.5 s, whatever it reads; a new load drops the reading due.
- Origin: T-876.
- Done when: the log tells an append half done from tracks that stay apart, and covers every source of a break.
- Tests: TS-878

### T-879 The numbering of an earlier break kept in a chain of breaks
- [x] Status · F-23 · F-24 · F-28 · F-38 · B-054 · B-066 · done 2026-12-26: Purple's. `sequenceShifts` (F-23) was cleared at a poll without ads and at the first release of a break (F-38), told by `releaseMark`, which only a poll without ads set back to 0. When stitched breaks follow each other before Twitch drops the block of the one before, no poll is without ads: from the third break on the backup was numbered with an earlier break's shift. The player went past a live segment (a 2 s hole, F-33 moves over it), F-24 and F-28 restarted it up to three times in 1.6 s, or the page's playlist at the break's end started past the player's next number with live segments it had, which F-28 does not see. Fix: a stitched ad that starts after the release mark is another break, and what the last one kept goes as at a playlist without ads (`breakOver`): the shifts, the mark, the held backups (F-59), the archive's numbers (F-62), the state of F-53 and F-54. Each break has its own `earlyRelease`. In T-876's runs the player wrote the repeated segments where they were (5 such playlists, Firefox 162), the sound and the picture together but for one frame shown 1.8 s late. Not #114's: its log has one break a load, and a new load clears all of it.
- Origin: 2026-12-26, T-876's runs (a break every 30 s, the block held 24 s).
- Open: how often three breaks come that close on Twitch (B-039 has a preroll that goes on into a midroll). Not run in a browser with the fix.
- Tests: TS-879, `docs/findings/probes/chained_breaks_probe.ts`

### T-880 A restart into the live archive for one poll, right before a break ends
- [ ] Status · F-38 · F-62 · open: seen in T-876's written breaks: the last poll before F-38's release finds every backup with ads, so F-62 restarts the player into the archive, and the release restarts it out of it 0.05 to 0.18 s later (3 times in 2 sessions).
- Origin: 2026-12-26, T-876's runs.
- What to check: whether the archive can wait when the playlist is marked live again (the release comes with the second live segment, 4 s after the marker), against the seconds of blank segments that wait would give.
- Done when: no restart into the archive in the seconds before a release, or the reason it is better kept.
- Tests: level 1 (`archive.int.spec.ts`)

### T-881 The stitch between two flows marked in place of a restart
- [x] Status · F-28 · F-65 · done 2026-12-26, behind `markStitches`, on by default (the maintainer's decision, for Chromium too): an `EXT-X-DISCONTINUITY` before the first segment past the player's last one when it is not the live segment after it, by the segments the player asks for (the worker's `fetch` hook), in the playlists Purple edits or takes from a backup (rule 3). Firefox 162 and Brave 158, two channels, another flow at every playlist of the break: in step, no restart, 3 stitches marked of 3 a session; with numbers that move inside the break, 12 and 9 marks and in step, where today's restarts left Firefox 1.8 s apart for 3.5 s ([finding](findings/2026-12-26-desync-after-home-backups.md)).
- Origin: T-876, the maintainer's question of how a mark holds when each `.ts` can come from another flow.
- Price: the live segments that come again are shown again, so the player ends 3 to 4 s further behind the live stream after three breaks 34 s apart; F-28's restart puts it back 1 s from it. Where the page comes back 4 or 5 segments ahead (F-28's row) that would be 8 to 10 s shown again: with more than one again (`STITCH_AGAIN_MAX`) the player is restarted, as without the setting.
- Open: seen at breaks written into the stream and in sim/ only; Twitch's own breaks and Firefox on Windows are for the logs of the version that has it (`stitch again=N`, then `avsync moment=stitch`).
- Tests: TS-881, L2-26 (`sim/` `blockMs`), `docs/findings/probes/flow_change_mark_probe.ts`, `av_content_probe.py run --turns own --under`

### T-882 Level 2 scenarios whose break the page no longer gets
- [x] Status · F-12 · F-63 · done 2026-12-26: 14 of the 25 scenarios failed on 2.11.0 (Brave 158): the page asks `embed` since F-63 (T-871), and they gave its break, numbers or dates to `popout`, or failed `embed`. L2-02, 03, 06, 09, 10, 11, 13, 14, 15, 21 and 24 have the page's break on `embed` now; L2-07, 17 and 20, where `embed` is the type that fails, turn `embedPageToken` off; L2-01 expects `embed`. Two depended on where the polls fall in a segment and failed on Firefox alone: L2-21 turns `holdBackupTokens` off, and L2-13, 14, 15 and 26 read the buffers' ends after each delivery: inside one Firefox has them up to 1.2 s apart, and L2-26 failed the first run on `main` twice for that, with 0.02 s at its end; the median of the last 8 is what counts, since L2-13 had one of 30 at 2.04 s on Chrome in the next run. L2-06 is skipped on Chromium on Linux (no HEVC in Media Source).
- Origin: 2026-12-26, the baseline for L2-26.
- Tests: `python e2e/run.py level2`

### T-883 Level 2 on Firefox
- [x] Status · done 2026-12-26: `e2e/run.py --browser firefox`. `e2e/sim.py` answers Twitch's hosts from `sim/` through BiDi's network interception, the player worker's requests and their bodies included; `e2e/firefox.py` `launch_level2` leaves only 127.0.0.1 reachable. The 26 scenarios pass on Firefox 162 on Linux.
- Origin: the maintainer, 2026-12-26: level 2 on Chrome and on Firefox.
- Tests: `python e2e/run.py level2 --browser firefox`

### T-884 Levels 1 and 2 on GitHub Actions
- [x] Status · done 2026-12-26 (first run: 51 scenarios passed on Chrome 158 and Firefox 161, one skipped, none at a second attempt, 12 minutes with nothing cached): `.github/workflows/tests.yml` at every push to a branch and on pull requests from forks: `bun run check`, and `e2e/run.py level2` on Chrome and Firefox in four parts each. Read access to the code only, no secret, every action pinned to a commit. The repository is public, so its runs take no minutes from the account (the reason of T-003 not to have them). The pre-commit hook stays, now executable in the repository: git skipped it in a clone on Linux or macOS.
- Origin: the maintainer, 2026-12-26.
- Files: `.github/workflows/tests.yml`, `.github/actions/setup/action.yml`, `e2e/run.py`, `e2e/fix_nodriver.py`
- Tests: TS-884

### T-885 No live stream when Twitch refuses the page's `embed` token
- [ ] Status · F-63 · F-64 · B-015 · open: the page's token request is asked as `embed` only (`page/fetch-hook.ts`), and nothing asks again when the answer has no token. In `sim/`, with `embed` answered with an error, the page's player does not load (L2-07 and L2-17 on 2.11.0, 2026-12-26). Not seen on twitch.tv; the reference script reports server errors for `embed` (B-015). Those scenarios run with `embedPageToken` off since T-882, so none covers it.
- Origin: 2026-12-26, T-882.
- What to check: the request as the page made it, sent when the answer for `embed` has no `streamPlaybackAccessToken`; reading the answer only from a clone (rule 4).
- Done when: with `embed` refused the live stream plays, in level 1 and in L2-07 with the defaults.
- Tests: level 1 (`page/fetch-hook.spec.ts`), L2-07

## Open decisions

- E12 (proxy): the servers went offline in 2023 (#79) and the worker does not read `toggleProxy` or `proxyUrl`. Either bring back the proxy path with a user-provided URL or keep only the UI.
- `purpleadblockserver` submodule: declared in `.gitmodules`, no gitlink in the repo.
- README: recommends `pixeltris/TwitchAdSolutions`, which is archived; replace with Brave's setup (Shields Aggressive + Brave Twitch/Experimental lists) or drop the recommendation.
