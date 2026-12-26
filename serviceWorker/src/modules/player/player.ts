import { isLogin } from "../../login";
import { Stream } from "../stream/stream";
import { Setting } from "./setting.interface";
import { StreamType } from "../stream/interface/stream.enum";
import { Server, StreamUrl, type VariantTarget } from "../stream/interface/stream.types";
import { blankAds, mergeWithBackups, readSegments, resolveUri, stripAdDateranges } from "./m3u8";
import { AdClass, detectAds, isCleanBackup, isStitchedMarker } from "./ad-detector";
import { AdBreak } from "./ad-break";
import { breakDetails } from "./break-info";
import { liveMarkerOver, releaseHeldAds, stitchedAdAfter } from "./early-release";
import { scrubAdMarkup } from "./ad-markup";
import { FastAutoplay } from "./fast-autoplay";
import { EARLY_RELOAD_POLLS, EarlyReload, podLength } from "./early-reload";
import { liveNumberAt, newestLiveContent, newestNumber, sequenceReference, sequenceShift, shiftSequence, type SequenceReference } from "./sequence";
import { StitchMarks } from "./stitch-marks";
import { parseVariants } from "../stream/master";
import { ANONYMOUS, HOME_BACKUP_TYPES, tokenParams } from "../stream/backup-type";
import { KeptSessions, newestDate } from "../stream/kept-sessions";
import { archiveWindow } from "./archive";
import { eventsOn, type BackupOutcome, type PurpleEvent, type WorkerContext } from "../../scope";

// F-09 (docs/feat.md). T-819: the types that give 720p first; picture-by-picture (360p only) after them, so a break
// that rotates through backups stays at 720p when one of them is clean
export const DEFAULT_BACKUP_PLAYER_TYPES: string[] = [
  StreamType.SITE,
  StreamType.POPOUT,
  StreamType.FRONTPAGE,
  StreamType.MOBILE_WEB,
  StreamType.EMBED,
  StreamType.PICTURE,
];

// F-35 (T-838): backup types asked with platform android (<playerType>@android, stream/backup-type.ts). On 2026-11-27,
// logged in, no type asked with android had ad segments at any break measured, while the web ones had at every preroll
// (but picture-by-picture); logged out site@android had what site had, and picture-by-picture@android had none
// (docs/findings/2026-11-27-logged-in-backups.md). T-846: on 2026-12-06 site@android had ads at every logged-in break
// measured, and picture-by-picture with any platform at none (B-064, docs/findings/2026-12-06-android-backups-with-ads.md).
// site@android lists the source quality: it goes after the types that give 720p, before picture-by-picture (360p,
// T-819). picture-by-picture@android (360p) goes after the list
const ANDROID_SITE = `${StreamType.SITE}@android`;
const ANDROID_PICTURE = `${StreamType.PICTURE}@android`;
export const ANDROID_BACKUP_TYPES: string[] = [ANDROID_SITE, ANDROID_PICTURE];

// F-43 (T-850)
export { HOME_BACKUP_TYPES };
// F-41 (T-848): `autoplay` (android) asked without the viewer's Authorization; logged in, the one token that gave live
// segments through most breaks of the afternoon of 2026-12-06 when asked before them (8 of 11, B-065)
export const ANONYMOUS_AUTOPLAY = `${StreamType.AUTOPLAY}${ANONYMOUS}`;
// F-59 (T-863): the held backups read again at one poll, and how long each read may take (the poll waits for them)
export const HELD_RECHECK_MAX = 4;
export const HELD_RECHECK_TIMEOUT_MS = 3000;
// F-65 (T-881): how many live segments again a mark is for (each is shown again, 2 s); with more the player is
// restarted, as F-28 does
export const STITCH_AGAIN_MAX = 1;
// F-59: the 360p types; the others list the source quality
const LOW_QUALITY_TYPES = new Set<string>([StreamType.AUTOPLAY, ANONYMOUS_AUTOPLAY, StreamType.PICTURE, ANDROID_PICTURE]);

// T-859: isLogin lives in login.ts, shared with the page hook (F-63)
export { isLogin };

// F-10: how long a type whose backup had ads (or announced its own break) is left out of the chain
export const CONTAMINATED_MS = 5000;
// F-61: the least time between two new tokens of a type whose backups listed ads (breakTokenIntervalMs)
export const BREAK_TOKEN_INTERVAL_MS = 30_000;
// F-14: how long after the last poll that listed it an ad URI is still answered with the blank segment (as Brave's script)
export const BLANK_TTL_MS = 120_000;
// E6, F-18: wait between pause and play at the break edges unless pausePlayDelayMs sets another; 1500 until soak d
// measured 0 against it (docs/findings/2026-10-08-pause-length.md)
export const PAUSE_PLAY_DELAY_MS = 0;
// F-19: at most one prewarm per this many ms (the page asks for a picture-by-picture master every 8 to 14 min, B-037)
export const PREWARM_MS = 60_000;
// F-34 (T-838): how long a poll with ad segments waits for the backup token requests already in flight (F-19, F-22)
export const PENDING_TOKENS_MS = 2000;
// F-38 (T-849): live segments after the held ad block for its release (the reference script's EarlyAdRelease: 2)
export const RELEASE_LIVE_SEGMENTS = 2;
// F-52 (T-853): a backup's playlist that has not come in this time is a failed request (the reference script's
// fetchWithTimeout, 8 s, from TTV-AB)
export const BACKUP_FETCH_TIMEOUT_MS = 8000;
// F-39 (T-849): with earlyAdRelease off, live segments after the held ad block for the break to end on the live marker
// (the reference script's LiveMarkerBreakEnd without EarlyAdRelease: 4)
export const MARKER_LIVE_SEGMENTS = 4;
// F-62 (T-869): how often the archive's playlist is read at most, and how long its last read stands in for a failed one
export const ARCHIVE_READ_MS = 3000;
export const ARCHIVE_STALE_MS = 20_000;

export class Player {
  integrityToken = ""; //the integrity token

  streamList: Stream[] = []; //the list of streams that are currently being played
  actualChannel: string = ""; //the channel
  playingAds = false; //if the stream is playing ads
  setting: Setting | undefined; //the settings
  quality: string = ""; //the quality of the stream
  freeStream: boolean = false; //if the stream is free
  private playerVariants = new Map<string, { stream: Stream; variant: StreamUrl }>(); //variant URL (without query) of the player's masters
  private pinnedType: string | null = null; // F-10: type of the last clean backup delivered
  private contaminatedUntil = new Map<string, number>(); // F-10: type -> time (ms) until which it is skipped
  private adTokenAt = new Map<string, number>(); // F-61: type -> when its last new token after ads was asked
  // F-59 (T-863): per full-quality type, the first backup of this break whose playlist had ads: its server and variant,
  // the newest segment number of its last read without ads (-1: none since its last read with ads), its last read (ms)
  private heldBackups = new Map<string, { server: Server; variant: StreamUrl; cleanNumber: number; lookedAt: number }>();
  private blankUris = new Map<string, number>(); // F-14: ad URI -> time (ms) of the last poll that listed it
  private givingBlank = false; // F-37: the last playlist given lists ad segments answered blank
  private blankFetched = 0; // F-37: blank segments the player fetched since the last playlist without them
  private passedUris = new Map<string, number>(); // F-31: ad URI the player got as an ad -> time (ms) of the last poll that listed it
  private lastPrewarm = -Infinity; // F-19: time (ms) of the last prewarm
  private pageSequence: SequenceReference | null = null; // F-23: newest live segment of the last page playlist without ads
  private sequenceShifts = new Map<string, number>(); // F-23: backup variant URL (without query) -> shift, for this break
  // F-38 (T-849): the live marker's time (ms) once the page's playlist was released in this break (0: not released), and
  // the same per backup type
  private releaseMark = 0;
  // F-38: per backup server (F-40 keeps two of a type, each with its own break)
  private backupMarks = new WeakMap<object, number>();
  // F-24, F-28: the last playlist given to the player: where it came from, the newest number given since the last
  // restart (T-833: the player waits past the last number it had, so a playlist that ends below it does not move it
  // back) and the newest live segment the player has (T-832: across playlists, the page's blanked or merged ones too)
  private delivered: { source: string; newest: number; newestLive: number | null } | null = null;
  // F-65 (T-881): what the player downloaded, and whether the stitch marked now was told (stitchMarked)
  private stitches = new StitchMarks();
  private stitchTold = false;
  // T-831: the polls take their turns, so what each gives and records follows the order the player asked
  private polling: Promise<unknown> = Promise.resolve();
  // F-30 (T-605): whether the main playlist is in a break Purple blocks right now; the page is told when it changes
  private blocking = false;
  // F-31: the break's first playlist with no ad segment left was told to the page (playlistClean)
  private cleanTold = false;
  // F-15 (T-601): pause/play at the edges of a break (E6); with reloadAfterAd, a reload at its end
  private adBreak = new AdBreak({
    pauseAndPlay: () => this.edgePauseAndPlay(),
    reload: () => this.reload(),
    reloadAfterAd: () => this.setting?.reloadAfterAd === true,
  });

  // F-53 (T-854): autoplay first at the break after one only autoplay served
  private fastAutoplay = new FastAutoplay();
  // F-60 (T-865): the backup sessions kept across a page reload; the newest PROGRAM-DATE-TIME of the page's last playlist
  private kept = new KeptSessions();
  // F-62 (T-869): the number the archive's first segment gets in this break (null: the archive not given in it), and
  // the archive's last playlist read
  private archiveBase: number | null = null;
  private archiveRead: { url: string; text: string; at: number } | null = null;
  private pageNewest: number | null = null;
  // F-54 (T-855): the player reloaded after polls with only blank segments; when Purple last asked a reload
  private earlyReload = new EarlyReload();
  private lastReloadAt = -Infinity;

  constructor(private readonly scope: WorkerContext) {}

  getQuality = () => this.scope.postMessage({ type: "getQuality" });
  getSettings = () => this.scope.postMessage({ type: "getSettings" });
  pause = () => this.scope.postMessage({ type: "pause" });
  play = () => this.scope.postMessage({ type: "play" });
  // F-15: the page reloads the player and answers with reloadResult
  reload = () => {
    this.lastReloadAt = Date.now();
    this.emit({ type: "reloadRequested" });
    this.scope.postMessage({ type: "reload" });
  };

  // F-19 (T-409): with prewarmBackups (default on since T-410), the page's picture-by-picture request, 3 to 14 s before
  // each stitched midroll (B-044), brings a token and master for the backup types, at most once every PREWARM_MS.
  // T-410: only the types with no stored master (none yet, or dropped when their backup failed or announced a break)
  prewarmBackups = () => {
    const stream = this.currentStream();
    if (this.setting?.prewarmBackups === false || !stream) return;
    const now = Date.now();
    if (now - this.lastPrewarm < PREWARM_MS) return;
    const types = this.backupPlayerTypes().filter((type) => !stream.getStreamByStreamType(type).length);
    if (!types.length) return;
    this.lastPrewarm = now;
    for (const type of types) stream.createStreamAccess(type, this.integrityToken, tokenParams(type).platform);
    this.emit({ type: "backupsPrewarmed", count: types.length });
  };

  // F-22 (T-812): with prewarmAtLoad (default on), the page's usher request for a channel brings the same prewarm,
  // for midrolls announced in the first seconds of a load
  prewarmAtLoad = () => {
    if (this.setting?.prewarmAtLoad !== false) this.prewarmBackups();
  };

  // F-15: a reload the page could not do (no player found) falls back to pause/play (E6)
  onReloadResult = (ok: boolean) => {
    this.emit({ type: "playerReloaded", ok });
    if (!ok) this.pauseAndPlay();
  };

  setSettings = (setting: Setting) => {
    this.setting = setting;
    this.scope.logger("Settings loaded");
  };

  setIntegrityToken = (integrityToken: string) => this.integrityToken = integrityToken;

  pauseAndPlay = async () => {
    this.stitches.restarted(); // F-65
    this.pause();
    const delay = this.pausePlayDelay();
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    this.play();
    this.play();
  };

  // F-21 (T-809): E6 at the break edges only with pausePlayOnBreaks (default off since T-809, with F-23 on: its restart
  // left the player about 1 s of buffer); the reload fallback (F-15) is not one
  private edgePauseAndPlay = () => {
    if (this.setting?.pausePlayOnBreaks !== true) return;
    this.pauseAndPlay();
  };

  // F-18 (T-604): a number of ms from 0 up, else the default
  private pausePlayDelay = (): number => {
    const value = this.setting?.pausePlayDelayMs;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : PAUSE_PLAY_DELAY_MS;
  };

  onStartAds = () => {
    this.scope.logger("ads started");
    this.edgePauseAndPlay();
  };
  onEndAds = () => {
    this.scope.logger("ads ended");
    this.edgePauseAndPlay();
  };

  isAds = (x: string, allowChange: boolean = false) => {
    const ads = this.hasAds(x);
    // const ads: boolean = Math.random() < 0;
    if (!allowChange) return ads;
    this.adBreak.poll(ads);
    this.playingAds = ads;

    return this.playingAds;
  }

  // some ads are not in the principal stream
  freeStreamChanged(x: boolean) {
    this.scope.logger("freeStreamChanged:", x);
    // call pause and play when changed
    if (this.freeStream != x) this.edgePauseAndPlay();
    this.freeStream = x;
  }

  // ad segments in the playlist (F-02, F-03); markers over live segments alone (MARKED_LIVE) are not ads here
  hasAds = (x: string) => detectAds(x ?? "").class === AdClass.SSAI;

  currentStream = (channel: string = this.actualChannel): Stream => {
    return this.streamList?.find((x: Stream) => x.channelName === channel)!;
  };

  isWhitelist(): boolean {
    return this.setting?.whitelist?.includes(this.actualChannel) || false;
  }

  // `url`: the media playlist's URL, to resolve relative segment URIs (T-502)
  // T-831: a poll starts after the one before it has given its playlist (or after POLL_TURN_MS, if that one hangs), so
  // two polls never give the player their playlists out of order or record each other's source
  async onFetch(text: string, url: string = ""): Promise<string> {
    const before = this.polling;
    const turn = (async () => {
      await this.waitFor(before);
      const given = await this.playlistFor(text, url);
      const { marked, tooMany } = this.markStitch(given, text, url);
      const restarted = this.followSequence(given, marked != null, tooMany);
      this.afterBlank(given, restarted);
      if (given.adsLeft) this.notePassedAds(given.adsLeft.text, url, given.adsLeft.indexes);
      this.noteClean(given);
      this.reportKept();
      const out = this.forPlayer(marked != null && !restarted ? marked : given.text);
      this.withMarks(() => this.stitches.given(out, url));
      return out;
    })();
    this.polling = turn.catch(() => {});
    return turn;
  }

  // F-49, F-50 (T-853): the client-side ad slot's DATERANGE out (stripAdSlotMarkers, default on), the ad's URLs and
  // verifications emptied (scrubAdUrls, default on), on every playlist given to the player but a whitelisted channel's
  private forPlayer(text: string): string {
    // before the usher Purple has no stream for the channel and gives the playlist as Twitch sent it (T-103)
    if (!this.currentStream() || this.isWhitelist()) return text;
    try {
      return scrubAdMarkup(text, { slots: this.setting?.stripAdSlotMarkers !== false, urls: this.setting?.scrubAdUrls !== false });
    } catch {
      return text;
    }
  }

  private async waitFor(poll: Promise<unknown>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([poll, new Promise((resolve) => (timer = setTimeout(resolve, POLL_TURN_MS)))]);
    clearTimeout(timer);
  }

  // F-65 (T-881): with markStitches (default on), the playlist with an EXT-X-DISCONTINUITY where the player goes on in
  // a flow that numbers the stream differently (stitch-marks.ts), told once per stitch; null when there is nothing to
  // mark. A playlist that goes out as Twitch sent it is never marked (rule 3): F-28 restarts the player there.
  // `tooMany`: the live segments again when they are over STITCH_AGAIN_MAX, for a restart (F-28, unless it is off)
  private markStitch(given: Given, sent: string, url: string): { marked: string | null; tooMany: number } {
    const marked = given.text === sent ? null : this.withMarks(() => this.stitches.mark(given.text, url));
    const tooMany = marked && marked.again > STITCH_AGAIN_MAX && this.setting?.restartOnRepeat !== false ? marked.again : 0;
    if (!marked || tooMany) {
      this.stitchTold = false;
      return { marked: null, tooMany };
    }
    if (!this.stitchTold) this.emit({ type: "stitchMarked", count: marked.again });
    this.stitchTold = true;
    return { marked: marked.text, tooMany: 0 };
  }

  // F-65: a request of the player
  asked = (url: string) => {
    this.withMarks(() => this.stitches.downloaded(url));
  };

  // F-65: nothing with the setting off; a failure of the marks leaves the playlist and the request as they are (rule 5)
  private withMarks<T>(use: () => T): T | null {
    if (this.setting?.markStitches === false) return null;
    try {
      return use();
    } catch (e) {
      this.scope.logger(e);
      return null;
    }
  }

  // F-24 (T-818): the player asks for the number after the last segment it fetched. When the playlist it gets now comes
  // from another source than the last one and lists nothing up to that one's newest number (after a pre-roll the
  // page's playlist numbers from 0, B-029, while the backups number from the live sequence), it would wait for numbers
  // that do not come: with restartOnSequenceBack (default on) it is restarted, E6's pause and play, once
  // F-28 (T-826): when the playlist lists a live segment the player already has under the number after the last one
  // the player has (the page's playlist numbers the stream further ahead after a stitched midroll, B-054, and comes
  // back untouched at the end of the break), the player would fetch it again: it writes its audio over itself and
  // appends its video again, so the picture falls behind the sound by the segments fetched again. With restartOnRepeat
  // (default on) it is restarted, E6's pause and play, so it starts over on that playlist
  // T-832: the newest live segment the player has is kept across the page's playlists blanked or merged (they list none
  // at their newest number): at the end of a break whose last playlists were the page's, the page's playlist comes back
  // numbering the stream further ahead and lists live segments the player has
  // T-833: the player asks for the number after the last one it had, also when a playlist ends below it (a backup's
  // playlist from a node behind, B-048): the newest number given is kept until a restart, and a playlist adds to the
  // live segments the player has only with the numbers past it
  // F-65: a `marked` playlist needs no F-28, and the live segments the player has are counted from it again; `tooMany`
  // live segments again by what the player downloaded restart it also when the playlists given do not show them
  private followSequence(given: Given, marked = false, tooMany = 0): boolean {
    const newest = newestNumber(given.text);
    if (newest == null) return false;
    const previous = this.delivered;
    const found = previous ? this.restartFor(previous, given, newest) : null;
    const again = previous && tooMany ? { event: "segmentRepeat" as const, count: tooMany, log: "segment again", numbers: [previous.newest, "->", newest] } : null;
    const restart = found && found.event !== "segmentRepeat" ? found : marked ? null : again ?? found;
    const after = !previous || restart ? null : previous.newest;
    const own = marked ? liveNumberAt(given.text, newest) : given.newestLive ? given.newestLive(after) : after == null || newest > after ? liveNumberAt(given.text, newest) : null;
    const carried = !previous || restart || marked || previous.newestLive == null ? own : own == null ? previous.newestLive : Math.max(previous.newestLive, own);
    this.delivered = { source: given.source, newest: after == null ? newest : Math.max(after, newest), newestLive: carried };
    if (!restart) return false;
    this.scope.logger(restart.log, ...restart.numbers);
    this.emit({ type: restart.event, count: restart.count });
    this.pauseAndPlay();
    return true;
  }

  // F-37 (T-841, #114): the blank segment holds no media, and after a break whose ad segments the player fetched blank
  // its audio went on where it was while its video went on 40 s further (the hole of the break): the two tracks had no
  // moment in common and the playhead stood for minutes with 32 s buffered (Firefox 161, a TS channel, 2026-11-27;
  // Brave's scriptlet reloads the player after it gave blank segments). With restartAfterBlank (default on), the first
  // playlist without blank segments after the player fetched some restarts it, E6's pause and play, unless F-24 or
  // F-28 just did. A blank segment asked after that playlist (a request on its way) is not counted
  blankAnswered = () => {
    if (this.givingBlank) this.blankFetched++;
  };

  private afterBlank(given: Given, restarted: boolean) {
    if (given.blank) {
      this.givingBlank = true;
      return;
    }
    this.givingBlank = false;
    const fetched = this.blankFetched;
    this.blankFetched = 0;
    if (!fetched || restarted || this.setting?.restartAfterBlank === false) return;
    this.scope.logger("restart after blank segments:", fetched);
    this.emit({ type: "blankRestart", count: fetched });
    this.pauseAndPlay();
  }

  private restartFor(previous: NonNullable<Player["delivered"]>, given: Given, newest: number) {
    // F-62 (T-869): with archiveRestart (default on), a switch to or from the archive's playlist: the archive runs behind
    // the live stream and its 10 s segments do not end where the player's last segment ended
    if (previous.source !== given.source && (previous.source === ARCHIVE_SOURCE || given.source === ARCHIVE_SOURCE) && this.setting?.archiveRestart !== false) {
      const into = given.source === ARCHIVE_SOURCE;
      return { event: "archiveRestart" as const, count: into ? 1 : 0, log: into ? "archive: restart into it" : "archive: restart out of it", numbers: [previous.newest, "->", newest] };
    }
    if (previous.source !== given.source && newest < previous.newest && this.setting?.restartOnSequenceBack !== false) {
      return { event: "sequenceRestart" as const, count: previous.newest - newest, log: "sequence back", numbers: [previous.newest, "->", newest] };
    }
    if (this.setting?.restartOnRepeat === false || previous.newestLive == null) return null;
    const next = liveNumberAt(given.text, previous.newest + 1);
    if (next == null || next > previous.newestLive) return null;
    return { event: "segmentRepeat" as const, count: previous.newestLive - next + 1, log: "segment again", numbers: [previous.newestLive, "->", next] };
  }

  private async playlistFor(text: string, url: string): Promise<Given> {
    // no stream stored for the channel yet (media playlist before the usher)
    if (!this.currentStream()) return { ...fromPage(text), adsLeft: { text } };
    // F-60: the stream clock a kept session's first read is compared with
    this.pageNewest = newestDate(text) ?? this.pageNewest;
    if (this.isWhitelist()) {
      this.emit({ type: "whitelisted" });
      this.setBlocking(false);
      return fromPage(text);
    }
    // T-202: markers over live segments: the ad comes client-side (F-04); no backup, no pause/play.
    // F-14: a stitched break announced past the last segment (B-034) ends with prefetch lines to its first ad segments,
    // which the player fetched before the first poll with ad segments: they go, and their URIs are answered blank
    if (detectAds(text).class === AdClass.MARKED_LIVE) {
      // F-30: the marker's ad comes client-side and the page blocks its request (F-04), unless blockCsai is off.
      // F-31: a stitched-ad marker is a stitched break announced ahead (B-034), any other one a client-side break
      this.setBlocking(this.setting?.blockCsai !== false, () => this.breakInfo(text, url, text.split("\n").some((line) => isStitchedMarker(line.trim())) ? "stitched" : "csai"));
      this.pageSequence = sequenceReference(text) ?? this.pageSequence;
      if (this.setting?.stripFallback === false) return fromPage(text);
      const announced = blankAds(text, [], url);
      if (!announced.uris.length) return fromPage(text);
      this.listBlank(announced.uris, announced.uris.length);
      return { ...fromPage(this.adMarkers(announced.text)), blank: true };
    }
    // F-38 (T-849): with earlyAdRelease (default on), a playlist whose stitched ads are over (Twitch marked it live
    // again and RELEASE_LIVE_SEGMENTS live segments follow the ad block it holds, B-066) goes without the block
    const released = this.releaseHeld(text, url);
    if (released) {
      this.earlyReload.fed();
      return released;
    }
    const ads = this.hasAds(text);
    // F-39 (T-849): with liveMarkerBreakEnd (default on), a poll whose stitched ads are over ends the break's state (the
    // badge, F-15) while its playlist still goes through the backups (earlyAdRelease off: MARKER_LIVE_SEGMENTS)
    const over = ads && this.setting?.liveMarkerBreakEnd !== false && liveMarkerOver(text, MARKER_LIVE_SEGMENTS);
    this.adBreak.poll(ads && !over, this.releaseMark > 0);
    this.playingAds = ads && !over;
    // is ads and is the principal stream
    if (!ads) {
      this.setBlocking(false);
      this.scope.logger("Stream is free");
      // F-23: the page's numbering outside breaks; inside a break the page's own numbers move (B-054)
      this.pageSequence = sequenceReference(text) ?? this.pageSequence;
      this.breakOver();
      return fromPage(text);
    }
    if (over) {
      this.setBlocking(false);
    } else {
      this.setBlocking(true, () => this.breakInfo(text, url, "stitched"));
      this.emit({ type: "adDetected" });
    }

    const dump: string[] = [];

    // F-09: the first backup without ads replaces the playlist (E4); a type without one gets a new token.
    // F-10: a type whose backup had ads is skipped for CONTAMINATED_MS, with no fetch and no token request.
    // F-25: at a switch of source, a clean backup that lists nothing past the player's newest number waits for the
    // types after it, and is used only when none of them is ahead
    // F-26: with parallelBackupFetch (default on), when the first type gives none, the other types' playlists are
    // asked at once and their answers taken in F-09's order (a preroll: each web type's backup has its own, B-052,
    // and one type after another took 0.44 s each, B-056)
    let behind: { type: string; variant?: StreamUrl; text: string; source: string } | null = null;
    const target = this.variantTarget(url);
    // F-53: with fastAutoplayFirst (default on, with lowQualityFallback), autoplay first after a break only it served
    const ordered = this.fastAutoplay.order(this.backupPlayerTypes(), this.setting?.fastAutoplayFirst !== false && this.setting?.lowQualityFallback !== false);
    const types = ordered.filter((type) => (this.contaminatedUntil.get(type) ?? 0) <= Date.now());
    // a type skipped by F-10 had ads in this break
    for (const type of ordered) if (!types.includes(type)) this.fastAutoplay.hadAds(type);
    // F-54: whether a type gave no backup for another reason than ads at this poll
    let notAds = false;
    // F-34 (T-838): with awaitPendingTokens (default on), the token requests already in flight for types with no
    // master (F-22's at the load, F-19's before a midroll) are waited for, PENDING_TOKENS_MS at most: at a preroll the
    // first poll with ads came 0.76 s after the load and every type had no master yet, so its ads went out blank
    if (this.setting?.awaitPendingTokens !== false) {
      const stream = this.currentStream();
      if (stream) await stream.waitForPending(types.filter((type) => !stream.getStreamByStreamType(type).length), PENDING_TOKENS_MS);
    }
    const rounds = this.setting?.parallelBackupFetch === false ? types.map((type) => [type]) : [types.slice(0, 1), types.slice(1)];
    // F-59: the types whose playlist was asked at this poll
    const read: string[] = [];
    for (const round of rounds) {
      const backups = await Promise.all(round.map((type) => this.fetchm3u8ByStreamType(type, target)));
      round.forEach((type, i) => this.noteBackup(type, backups[i], dump));
      for (const [i, type] of round.entries()) {
        const backup = backups[i];
        if (backup.dump.length || backup.status != null) read.push(type);
        if (!backup.data) {
          // F-31: why this type gave no backup
          this.tried(type, backup.contaminated ? "ads" : backup.status != null ? "status" : "noMaster", backup.status);
          if (backup.contaminated) this.fastAutoplay.hadAds(type);
          else notAds = true;
          continue;
        }
        const source = withoutQuery(backup.variant?.url ?? type);
        const aligned = this.alignSequence(backup.data, backup.variant, text);
        if (this.listsNothingNew(aligned, source)) {
          this.emit({ type: "backupBehind", playerType: type });
          this.tried(type, "behind");
          behind ??= { type, variant: backup.variant, text: aligned, source };
          continue;
        }
        this.tried(type, "clean");
        return this.useBackup(type, backup.variant, aligned, source);
      }
    }
    if (behind) return this.useBackup(behind.type, behind.variant, behind.text, behind.source);
    // F-59 (T-863): no type gave a clean backup: the held backups of the types not read at this poll
    const held = await this.recheckHeld(read);
    if (held) {
      const source = withoutQuery(held.variant.url);
      const aligned = this.alignSequence(held.text, held.variant, text);
      if (!this.listsNothingNew(aligned, source)) {
        this.emit({ type: "heldBackupServed", playerType: held.type });
        this.tried(held.type, "clean");
        return this.useBackup(held.type, held.variant, aligned, source);
      }
      this.emit({ type: "backupBehind", playerType: held.type });
      this.tried(held.type, "behind");
    }
    // F-62 (T-869): no backup without ads: the channel's live archive
    const archive = await this.archiveFor(text, target);
    if (archive) return archive;

    if (dump?.length) {
      this.freeStreamChanged(true);
    } else {
      this.freeStreamChanged(false);
    }
    
    const merged = mergeWithBackups([text, ...dump], this.setting?.alignByLiveSequence !== false);
    if (merged.replaced) this.emit({ type: "segmentsReplaced", count: merged.replaced });
    // F-14: the ad segments left are answered with the blank segment when the player requests them (stripFallback)
    // T-832: the live segments the player gets from it: the page's own and the ones that replaced its ads
    const content = (after: number | null) => newestLiveContent(text, detectAds(text).adSegments, merged.remaining, after);
    // F-31: the ad segments the merge left reach the player as ads when they are not answered blank (stripFallback off).
    // Counted from the merge, not detected again: the ad's DATERANGE still covers the segments it replaced
    const adsLeft = { text: merged.text, indexes: merged.remaining };
    if (!merged.remaining.length || this.setting?.stripFallback === false) return { ...fromPage(merged.text, content), adsLeft };
    const blanked = blankAds(merged.text, merged.remaining, url);
    this.listBlank(blanked.uris, blanked.segments);
    this.reloadIfOnlyBlank(merged.text, merged.remaining.length, text, !notAds);
    return { ...fromPage(this.adMarkers(blanked.text), content), adsLeft, blank: true };
  }

  // F-38 (T-849): the page's playlist without the ad block Twitch holds after the break's stitched ads (early-release.ts):
  // the player gets the live segments 26 s sooner (median, B-066) instead of backups or blank segments. The ad segments
  // dropped are answered blank if the player asks for them. F-39: with liveMarkerBreakEnd (default on) the break's state
  // ends at the first such poll; the reload of F-15 is skipped for a released break, as the reference script's
  // EarlyReleaseSkipReload.
  // Later polls of the break are released too while no new stitched ad starts, also once the marker left the window.
  // T-879: a stitched ad that starts after the mark is another break. When breaks follow each other before Twitch drops
  // the block of the one before, no playlist is without ads between them, and the shifts of F-23 kept from an earlier
  // break numbered the backup behind the page: the player went past a live segment, or got some again
  private releaseHeld(text: string, url: string): Given | null {
    if (this.setting?.earlyAdRelease === false) return null;
    if (this.releaseMark && stitchedAdAfter(text, this.releaseMark)) this.breakOver();
    const release = releaseHeldAds(text, RELEASE_LIVE_SEGMENTS, this.releaseMark);
    if (!release) return null;
    const first = !this.releaseMark;
    this.releaseMark = release.mark;
    this.listBlank(release.held.map((uri) => resolveUri(uri, url)), 0);
    const ends = this.setting?.liveMarkerBreakEnd !== false;
    this.adBreak.poll(!ends, true);
    this.playingAds = !ends;
    if (ends) this.setBlocking(false);
    else this.setBlocking(true, () => this.breakInfo(text, url, "stitched"));
    // F-23: the released playlist numbers the stream as Twitch's after the break does
    this.pageSequence = sequenceReference(release.text) ?? this.pageSequence;
    if (first) {
      this.sequenceShifts.clear();
      this.scope.logger("early release:", release.dropped, "segments,", release.seconds, "s");
      this.emit({ type: "earlyRelease", count: release.dropped });
    }
    return fromPage(release.text);
  }

  // what a break keeps for its own polls goes: at a playlist without ads, or at the ads of another break (T-879)
  private breakOver() {
    this.freeStream = false;
    this.sequenceShifts.clear();
    this.releaseMark = 0;
    this.heldBackups.clear();
    this.backupMarks = new WeakMap();
    this.fastAutoplay.breakOver();
    this.earlyReload.breakOver();
    this.archiveBase = null;
  }

  // F-38 (T-849): a backup whose own stitched ads are over, without its held block, when that leaves it clean; per
  // server, later polls of the break too while no new stitched ad starts
  private releaseBackup(type: string, server: object, text: string): string | null {
    if (this.setting?.earlyAdRelease === false) return null;
    const mark = this.backupMarks.get(server) ?? 0;
    const release = releaseHeldAds(text, RELEASE_LIVE_SEGMENTS, mark);
    if (!release || !isCleanBackup(release.text)) return null;
    this.backupMarks.set(server, release.mark);
    if (!mark) this.emit({ type: "backupReleased", playerType: type, count: release.dropped });
    return release.text;
  }

  // F-20 (T-811): with stripAdMarkers (default on), a playlist Purple delivers with blanked ad segments or an announced
  // break loses the ad's DATERANGE lines, which the page's ad UI starts from
  private adMarkers = (text: string) => (this.setting?.stripAdMarkers === false ? text : stripAdDateranges(text));

  // F-59 (T-863): with recheckHeldBackups (default on), when no type gave a clean backup at a poll, the held backups of
  // the types not read at it are read again on the playlist they already have: no token request, so no new viewer
  // session for Twitch to give its own ad. HELD_RECHECK_MAX at most, at once, HELD_RECHECK_TIMEOUT_MS each; one with a
  // read without ads first, then the one read longest ago. A backup is served after two reads in a row without ads
  // (F-38's release counts) whose newest segment moved, so a cached answer cannot select it; a failed read drops it.
  // Served, its type is no longer left out by F-10 and its server is its type's first, so the next polls read it first
  // (F-10 pins it). The reference script's held-session recheck, reimplemented
  private async recheckHeld(read: string[]): Promise<{ type: string; variant: StreamUrl; text: string } | null> {
    if (this.setting?.recheckHeldBackups === false || !this.heldBackups.size) return null;
    const candidates = [...this.heldBackups]
      .filter(([type]) => !read.includes(type))
      .sort(([, a], [, b]) => Number(b.cleanNumber >= 0) - Number(a.cleanNumber >= 0) || a.lookedAt - b.lookedAt)
      .slice(0, HELD_RECHECK_MAX);
    if (!candidates.length) return null;
    const looks = await Promise.all(candidates.map(async ([type, held]) => ({ type, held, text: await this.readHeld(type, held.variant) })));
    this.emit({ type: "heldRecheck", count: looks.length });
    let selected: { type: string; server: Server; variant: StreamUrl; text: string } | null = null;
    for (const { type, held, text } of looks) {
      held.lookedAt = Date.now();
      if (text == null) {
        this.heldBackups.delete(type);
        continue;
      }
      const usable = isCleanBackup(text) ? text : this.releaseBackup(type, held.server, text);
      if (!usable) {
        held.cleanNumber = -1;
        continue;
      }
      const newest = newestNumber(text);
      if (selected || newest == null) continue;
      if (held.cleanNumber >= 0 && newest > held.cleanNumber) selected = { type, server: held.server, variant: held.variant, text: usable };
      else held.cleanNumber = newest;
    }
    if (!selected) return null;
    this.heldBackups.delete(selected.type);
    this.contaminatedUntil.delete(selected.type);
    // F-60: a held backup served is a session read without ads
    this.kept.readClean(selected.type, selected.server, Date.now());
    const stream = this.currentStream();
    if (stream) {
      stream.removeServer(selected.server);
      stream.serverList.unshift(selected.server);
    }
    return selected;
  }

  // F-59: one held backup's playlist, null when its request fails or takes over HELD_RECHECK_TIMEOUT_MS
  private async readHeld(type: string, variant: StreamUrl): Promise<string | null> {
    const abort = typeof AbortController === "function" ? new AbortController() : null;
    const timer = abort ? setTimeout(() => abort.abort(), HELD_RECHECK_TIMEOUT_MS) : undefined;
    try {
      const response = await (abort ? this.scope.request(variant.url, { signal: abort.signal }) : this.scope.request(variant.url));
      if (!response.ok) {
        this.emit({ type: "requestFailed", what: "playlist", status: response.status, playerType: type });
        return null;
      }
      return await response.text();
    } catch (e) {
      this.scope.logger(e);
      this.emit({ type: "requestFailed", what: "playlist", status: 0, playerType: type });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // F-59: a full-quality type's first backup of the break with ads is kept for recheckHeld; a later read of the same one
  // with ads starts its count of reads without ads again
  private noteHeld(type: string, server: Server, variant: StreamUrl) {
    if (this.setting?.recheckHeldBackups === false || LOW_QUALITY_TYPES.has(type)) return;
    const held = this.heldBackups.get(type);
    if (!held) this.heldBackups.set(type, { server, variant, cleanNumber: -1, lookedAt: Date.now() });
    else if (held.server === server) Object.assign(held, { variant, cleanNumber: -1, lookedAt: Date.now() });
  }

  // F-09, F-10: what one type's answer leaves for the next polls: a new token when it gave no clean backup, the type
  // left out for CONTAMINATED_MS when its backups had ads; its playlists for the merge (E5).
  // F-40 (T-848): with holdBackupTokens (default on), the new token is added next to the type's first master instead of
  // replacing it: the token asked before the break gets out of its ad sooner than the ones asked inside it (B-062, B-065:
  // 809 tokens at 11 breaks listed ad segments from their first answer), when F-38 can release it, while each new token
  // still brings the live segments before its own ad for the merge (B-012, E5). A type has two masters at most.
  // The reference script holds its backup instead of asking new tokens; Purple's merge needs the new ones
  // (L2-15)
  private noteBackup(type: string, backup: { data: string | null; dump: string[]; contaminated: boolean }, dump: string[]) {
    const hold = this.setting?.holdBackupTokens !== false;
    if (!backup.data && this.wantsToken(type, backup.contaminated)) this.currentStream().createStreamAccess(type, this.integrityToken, tokenParams(type).platform, hold);
    if (backup.dump) dump.push(...backup.dump);
    if (backup.contaminated && !backup.data) this.contaminatedUntil.set(type, Date.now() + CONTAMINATED_MS);
  }

  // F-61 (T-866): with breakTokenIntervalMs (default BREAK_TOKEN_INTERVAL_MS, 0: off), a type whose backups listed ads
  // gets a new token at most once in that time; until then its masters are read again (F-10's 5 s apart, F-59). A token
  // asked inside a break lists ads (B-068: 0 of 442 logged out; T-867: tokens asked at a midroll's start listed ads
  // until the page's ended), and L2-23's midroll with no clean backup took 451 tokens in 227 s with one per poll.
  // A type with no master or whose playlist failed still gets one at once. With holdBackupTokens off every master with
  // ads goes (F-40), so the type has none left to read and gets a token at once too.
  private wantsToken(type: string, ads: boolean): boolean {
    const value = this.setting?.breakTokenIntervalMs;
    const interval = typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : BREAK_TOKEN_INTERVAL_MS;
    if (!ads || interval === 0 || this.setting?.holdBackupTokens === false) return true;
    const last = this.adTokenAt.get(type);
    if (last != null && Date.now() - last < interval) return false;
    this.adTokenAt.set(type, Date.now());
    return true;
  }

  // F-54 (T-855): with earlyReloadPolls (default 3), the player is reloaded after that many polls in a row whose playlist
  // lists only blank segments, unless every backup type had ads (early-reload.ts)
  private reloadIfOnlyBlank(given: string, blanks: number, text: string, allAds: boolean) {
    const value = this.setting?.earlyReloadPolls;
    const threshold = typeof value === "number" && Number.isFinite(value) ? value : EARLY_RELOAD_POLLS;
    const segments = given.split("\n").filter((line) => line.startsWith("#EXTINF")).length;
    const reload = this.earlyReload.poll({ allBlank: segments > 0 && blanks >= segments, allAds, pods: podLength(text), threshold, lastReloadAt: this.lastReloadAt, now: Date.now() });
    if (!reload) return;
    this.emit({ type: "earlyReload" });
    this.reload();
  }

  // F-62 (T-869): with archiveFallback (default on), when no backup serves a poll of a break without ads, the channel's
  // live archive (archive.ts): its variant by F-11, its newest segments numbered after the player's last number. The
  // archive is looked up at the page's usher request (lookUpArchive) and again here when none is known (for the next
  // polls). An archive whose playlist lists ads (none seen) is not given; one whose playlist is gone is dropped.
  private async archiveFor(page: string, target: VariantTarget): Promise<Given | null> {
    if (this.setting?.archiveFallback === false) return null;
    const stream = this.currentStream();
    if (!stream) return null;
    const archive = stream.archive;
    if (!archive) {
      stream.findArchive(this.integrityToken);
      return null;
    }
    const variant = archive.pick(target);
    if (!variant) return null;
    const text = await this.readArchive(variant.url);
    if (text === "gone") {
      stream.dropArchive();
      return null;
    }
    if (!text || !isCleanBackup(text)) return null;
    const first = this.archiveBase == null;
    const next = (this.delivered?.newest ?? (sequenceReference(page)?.sequence ?? 0) - 1) + 1;
    const window = archiveWindow(text, variant.url, this.archiveBase, next, this.delivered?.source === ARCHIVE_SOURCE ? this.delivered.newest : null);
    if (!window) return null;
    this.archiveBase = window.base;
    if (first) this.emit({ type: "archiveUsed", quality: variant.quality });
    return { text: window.text, source: ARCHIVE_SOURCE };
  }

  // F-62: the archive's media playlist; read again ARCHIVE_READ_MS after the last read (the player polls every 2 s, the
  // archive adds a segment every 10 s); a failed read gives the last one for ARCHIVE_STALE_MS; 403, 404 and 410: "gone"
  private async readArchive(url: string): Promise<string | "gone" | null> {
    const now = Date.now();
    const last = this.archiveRead?.url === url ? this.archiveRead : null;
    if (last && now - last.at < ARCHIVE_READ_MS) return last.text;
    const stale = last && now - last.at < ARCHIVE_STALE_MS ? last.text : null;
    const abort = typeof AbortController === "function" ? new AbortController() : null;
    const timer = abort ? setTimeout(() => abort.abort(), BACKUP_FETCH_TIMEOUT_MS) : undefined;
    try {
      const response = await (abort ? this.scope.request(url, { signal: abort.signal }) : this.scope.request(url));
      if (response.status === 403 || response.status === 404 || response.status === 410) return "gone";
      if (!response.ok) return stale;
      const text = await response.text();
      this.archiveRead = { url, text, at: now };
      return text;
    } catch (e) {
      this.scope.logger(e);
      return stale;
    } finally {
      clearTimeout(timer);
    }
  }

  // F-62: at the page's usher request, the channel's live archive is looked up for the breaks to come
  lookUpArchive = () => {
    if (this.setting?.archiveFallback === false) return;
    this.currentStream()?.findArchive(this.integrityToken);
  };

  private useBackup(type: string, variant: StreamUrl | undefined, text: string, source: string): Given {
    // F-10: autoplay and picture-by-picture (360p) are never pinned (T-802: the next midroll started on the 360p master);
    // F-41: autoplay~anon neither
    if (type !== StreamType.AUTOPLAY && type !== StreamType.PICTURE && type !== ANONYMOUS_AUTOPLAY) this.pinnedType = type;
    this.emit({ type: "backupUsed", playerType: type, quality: variant?.quality });
    this.fastAutoplay.servedType(type);
    this.earlyReload.fed();
    return { text, source };
  }

  // F-25 (T-820): with skipBackupBehind (default on), a playlist from another source than the last one given to the
  // player whose newest number is not past the newest given (T-833: kept across a playlist that ended below it): the
  // player would wait for it to move (a backup token asked a
  // moment before was behind in time, soak j: 2 s still)
  private listsNothingNew(text: string, source: string): boolean {
    if (this.setting?.skipBackupBehind === false || !this.delivered || this.delivered.source === source) return false;
    const newest = newestNumber(text);
    return newest != null && newest <= this.delivered.newest;
  }

  // F-23 (T-817): with alignBackupSequence (default on), a backup replacing the page's playlist gets the numbers the page's playlist
  // gives the same segment, from its last poll without ads (else the live segments before the ads of this one): by live
  // number with alignByLiveSequence (F-27, T-826, default on), else by date-time. The shift is kept per backup variant
  // for the break, so its numbers do not move between polls.
  private alignSequence(backup: string, variant: StreamUrl | undefined, main: string): string {
    if (this.setting?.alignBackupSequence === false) return backup;
    const key = withoutQuery(variant?.url ?? "");
    let shift = this.sequenceShifts.get(key);
    if (shift == null) {
      const reference = this.pageSequence ?? sequenceReference(main, true);
      const computed = reference ? sequenceShift(backup, reference, this.setting?.alignByLiveSequence !== false) : null;
      if (computed == null) return backup;
      shift = computed;
      this.sequenceShifts.set(key, shift);
      if (shift) this.emit({ type: "sequenceShifted", count: shift });
    }
    return shiftSequence(backup, shift);
  }


  // F-09: the setting's list (default: DEFAULT_BACKUP_PLAYER_TYPES); autoplay only with lowQualityFallback (default on), last.
  // F-35: the android types between them.
  // F-10: with pinBackupPlayerType (default on), the type of the last clean backup goes first.
  // `roll` (F-42): the break's; "load" for the tokens asked at a load (F-22), before any break is known
  backupPlayerTypes(): string[] {
    const custom = Array.isArray(this.setting?.backupPlayerTypes);
    const types = (this.setting?.backupPlayerTypes ?? DEFAULT_BACKUP_PLAYER_TYPES).filter((type) => type !== StreamType.AUTOPLAY && type !== ANONYMOUS_AUTOPLAY);
    // F-43 (T-850): with homeBackups (default on), channel_home_live and dashboard after site in the default list (a
    // list of the setting is used as it is)
    if (this.setting?.homeBackups !== false && !custom) types.splice(types.indexOf(StreamType.SITE) + 1, 0, ...HOME_BACKUP_TYPES);
    // F-35: with androidBackups (default on), site@android before the list's picture-by-picture (T-846; after the list
    // when it has none) and picture-by-picture@android after the list; a list that names one of them keeps it where it is
    if (this.setting?.androidBackups !== false) {
      if (!types.includes(ANDROID_SITE)) {
        const picture = types.indexOf(StreamType.PICTURE);
        types.splice(picture < 0 ? types.length : picture, 0, ANDROID_SITE);
      }
      if (!types.includes(ANDROID_PICTURE)) types.push(ANDROID_PICTURE);
    }
    const pinned = this.setting?.pinBackupPlayerType !== false && this.pinnedType && types.includes(this.pinnedType) ? this.pinnedType : null;
    const ordered = pinned ? [pinned, ...types.filter((type) => type !== pinned)] : types;
    if (this.setting?.lowQualityFallback === false) return ordered;
    // F-41 (T-848): with anonymousAutoplay (default on) and the page logged in, autoplay~anon before autoplay
    const anonymous = this.setting?.anonymousAutoplay !== false && this.loggedIn() ? [ANONYMOUS_AUTOPLAY] : [];
    return [...ordered, ...anonymous, StreamType.AUTOPLAY];
  }

  // F-41: the page's GQL requests carry the viewer's Authorization (F-05). Logged out, twitch.tv's PlaybackAccessToken
  // request carries `Authorization: undefined` (T-859): only a value with a token after its scheme is a login
  private loggedIn = () => Object.entries(this.scope.gqlHeaders ?? {}).some(([name, value]) => name.toLowerCase() === "authorization" && isLogin(value));

  // `status` (F-31): the HTTP status of the last playlist request that failed, 0 for a network error
  async fetchm3u8ByStreamType(accessType: StreamType | string, target: VariantTarget = { quality: this.quality }): Promise<{ data: string | null; dump: string[]; contaminated: boolean; variant?: StreamUrl; status?: number }> {
    let dump: string[] = [];
    let data: string = "";
    let contaminated = false;
    let variant: StreamUrl | undefined;
    let status: number | undefined;

    let servers: Server[] = this.currentStream().getStreamByStreamType(accessType);

    // do the all request in same time
    for (const server of servers) {
      //filter server url by quality or bestquality
      // T-407 (F-11): same quality and codec family as the player's variant
      const streamUrl = server.pick(target);

      //try get m3u8 content and return if don't have ads.
      // a backup without a URL or that fails to load is dropped; the next one is tried
      let text: string;
      try {
        if (!streamUrl) throw new Error("Stream Type: " + accessType + " - no variant");
        // F-52: with backupFetchTimeout (default on), aborted after BACKUP_FETCH_TIMEOUT_MS, its body included: a backup
        // that does not answer held the whole poll (the player waits for its playlist)
        const abort = this.setting?.backupFetchTimeout !== false && typeof AbortController === "function" ? new AbortController() : null;
        const timer = abort ? setTimeout(() => abort.abort(), BACKUP_FETCH_TIMEOUT_MS) : undefined;
        try {
          let response: Response;
          try {
            response = await (abort ? this.scope.request(streamUrl.url, { signal: abort.signal }) : this.scope.request(streamUrl.url));
          } catch (e) {
            status = 0;
            this.emit({ type: "requestFailed", what: "playlist", status: 0, playerType: accessType });
            throw e;
          }
          if (!response.ok) {
            status = response.status;
            this.emit({ type: "requestFailed", what: "playlist", status: response.status, playerType: accessType });
            throw new Error("Stream Type: " + accessType + " - status " + response.status);
          }
          text = await response.text();
        } finally {
          clearTimeout(timer);
        }
      } catch (e) {
        this.scope.logger(e);
        this.keptRead(accessType, server, null);
        this.kept.readNotClean(accessType, server);
        this.currentStream().removeServer(server);
        continue;
      }
      // F-60: a kept session's first read; one whose newest segment is far behind the page's is dropped as a failed one
      if (this.keptRead(accessType, server, text) === "stale") {
        this.kept.readNotClean(accessType, server);
        this.currentStream().removeServer(server);
        continue;
      }
      dump.push(text);
      // T-204: a backup announcing its own break is dropped like one with ads; its live segments still serve the merge.
      // F-38: one whose own stitched ads are over goes without its held block
      const released = isCleanBackup(text) ? null : this.releaseBackup(accessType, server, text);
      if (released) {
        data = released;
        variant = streamUrl;
        this.kept.readClean(accessType, server, Date.now());
        this.scope.logger("Stream Type: " + accessType + " - released");
        break;
      }
      if (!isCleanBackup(text)) {
        this.scope.logger("Stream Type: " + accessType + (this.isAds(text) ? " - Ads found" : " - Break announced"));
        this.kept.readNotClean(accessType, server);
        if (streamUrl) this.noteHeld(accessType, server, streamUrl);
        // F-40 (T-848): with holdBackupTokens (default on) the type's first master (its oldest token) stays through its
        // ads; the others go, as every one did before
        if (this.setting?.holdBackupTokens === false || server !== servers[0]) this.currentStream().removeServer(server);
        contaminated = true;
        continue;
      } else {
        data = text;
        variant = streamUrl;
        this.kept.readClean(accessType, server, Date.now());
        this.scope.logger("Stream Type: " + accessType + " - Free Stream");
        break;
      }

    }

    return { data: data, dump: dump, contaminated, variant, status };
  }

  // F-60: a kept session's first read, told to the page (keptSessionRead)
  private keptRead(type: string, server: Server, text: string | null) {
    const read = this.kept.firstRead(server, text, this.pageNewest);
    if (read) this.emit({ type: "keptSessionRead", playerType: type, kept: read === "fresh" ? (isCleanBackup(text ?? "") ? "clean" : "ads") : read });
    return read;
  }

  // F-60 (T-865): with keepBackupSessions (default on), the page's kept sessions (KeptStore) arrive at the worker's
  // start; the current channel's are added to its stream
  setKeptSessions = (value: unknown) => {
    if (this.setting?.keepBackupSessions === false) return;
    this.kept.setStore(value, Date.now());
    this.adoptKept();
  };

  // F-60: each kept session of the channel becomes its type's first server, before F-22's tokens at the load (which
  // skip the types that have one)
  private adoptKept() {
    const stream = this.currentStream();
    if (this.setting?.keepBackupSessions === false || !stream) return;
    const count = this.kept.adopt(this.actualChannel, { list: stream.serverList, add: (server) => stream.serverList.unshift(server) }, Date.now());
    if (count) this.emit({ type: "keptSessions", count });
  }

  // F-60: the sessions to keep (per type, the one read without ads last, else the oldest) go to the page when they change
  // (and again every KEPT_REFRESH_MS)
  private reportKept() {
    const stream = this.currentStream();
    if (this.setting?.keepBackupSessions === false || !stream) return;
    const message = this.kept.report(this.actualChannel, stream.serverList, this.backupPlayerTypes(), Date.now());
    if (message) this.scope.postMessage({ type: "backupSessions", ...message });
  }

  // F-08 (T-404): the page's usher request for the current channel, reused by its backups
  setUsherUrl(url: string) {
    const stream = this.currentStream();
    if (stream) stream.usherUrl = url;
  }

  // Variants of a master the player requested: their media playlists are recognized by URL, whatever their path.
  setPlayerMaster(text: string) {
    for (const variant of parseVariants(text)) this.playerVariants.set(withoutQuery(variant.url), { stream: this.currentStream(), variant });
    // F-23: a new page token numbers the stream from its own base; F-24: a new player starts from its first playlist
    this.pageSequence = null;
    this.sequenceShifts.clear();
    this.delivered = null;
    this.stitches.restarted();
    this.releaseMark = 0;
    this.backupMarks = new WeakMap();
    this.archiveBase = null;
  }

  // T-407: the variant of the player's master a media playlist URL belongs to; else the quality the player reported
  variantTarget = (url: string): VariantTarget => this.playerVariants.get(withoutQuery(url))?.variant ?? { quality: this.quality };

  isPlayerPlaylist = (url: string) => this.playerVariants.has(withoutQuery(url));

  // F-14: `uris` are answered with the blank segment from now on; blankInserted counts the new ones among the first `counted`
  private listBlank(uris: string[], counted: number) {
    const now = Date.now();
    const added = uris.slice(0, counted).filter((uri) => !this.isBlankSegment(uri)).length;
    for (const [uri, at] of this.blankUris) if (now - at > BLANK_TTL_MS) this.blankUris.delete(uri);
    for (const uri of uris) this.blankUris.set(uri, now);
    if (added) this.emit({ type: "blankInserted", count: added });
  }

  // F-14: an ad URI listed by a poll in the last BLANK_TTL_MS, answered with the blank segment instead of Twitch's
  isBlankSegment = (url: string) => {
    const at = this.blankUris.get(url);
    return at != null && Date.now() - at <= BLANK_TTL_MS;
  };

  // F-30 (T-605): the icon's badge follows this. Posted with any setting (not a debug event), only when it changes.
  // F-31 (T-606): a break's start says what is known of it (`info`: its kind, roll, announced length and quality), for
  // the diagnostic log's breakStart
  private setBlocking(blocking: boolean, info?: () => BreakInfo) {
    if (blocking === this.blocking) return;
    this.blocking = blocking;
    this.cleanTold = false;
    let details: BreakInfo | {} = {};
    try {
      if (blocking && info) details = info();
    } catch {
      details = {};
    }
    this.scope.postMessage({ type: "adState", blocking, ...details });
  }

  // F-31: the break's kind; roll and announced length from its DATERANGE (break-info.ts); the quality of the variant
  // the player is on (its media playlist's, else the one it reported)
  private breakInfo(text: string, url: string, kind: "stitched" | "csai"): BreakInfo {
    const info: BreakInfo = { kind, ...breakDetails(text) };
    const quality = this.variantTarget(url).quality || this.quality;
    if (quality) info.quality = quality;
    return info;
  }

  // F-31: what one backup type gave in this poll, or its token request (stream.ts)
  private tried(type: string, outcome: BackupOutcome, status?: number) {
    this.emit(outcome === "status" ? { type: "backupTried", playerType: type, outcome, status: status ?? 0 } : { type: "backupTried", playerType: type, outcome });
  }

  // F-31: the first playlist of a break with no ad segment left for the player (a clean backup, every ad replaced, a
  // client-side break's live segments); blanked ad segments are still ad segments
  private noteClean(given: Given) {
    try {
      if (!this.blocking || this.cleanTold || !eventsOn(this.scope)) return;
      const left = given.adsLeft ? (given.adsLeft.indexes ?? detectAds(given.adsLeft.text).adSegments).length : 0;
      if (left) return;
      this.cleanTold = true;
      this.emit({ type: "playlistClean" });
    } catch {
      // the diagnostic log is not worth a playlist
    }
  }

  // F-31 (T-606): the ad flags of the page's own access token, the `token` parameter of its usher request (JSON);
  // nothing else of the token (user, turbo, subscriber, ids) is read
  noteToken(usherUrl: string) {
    try {
      if (!eventsOn(this.scope)) return;
      const token = JSON.parse(new URL(usherUrl).searchParams.get("token") ?? "");
      if (!token || typeof token !== "object") return;
      const flags: NonNullable<PurpleEvent["flags"]> = {};
      for (const [key, name] of [["hide_ads", "hideAds"], ["show_ads", "showAds"], ["server_ads", "serverAds"], ["adblock", "adblock"]] as const) {
        if (typeof token[key] === "boolean") flags[name] = token[key];
      }
      if (Object.keys(flags).length) this.emit({ type: "tokenFlags", flags });
    } catch {
      // no token, or not JSON: nothing to say
    }
  }

  // F-31 (T-606): ad segments of a playlist the player gets that are neither replaced nor answered blank reach the
  // viewer; each URI is counted once while polls keep listing it (BLANK_TTL_MS). `indexes`: the ad segments (in segment
  // order), detected in `text` when not given. Only while the page records events, and never in the way of the playlist.
  notePassedAds(text: string, url: string, indexes?: number[]) {
    try {
      if (!eventsOn(this.scope)) return;
      const adSegments = indexes ?? detectAds(text).adSegments;
      if (!adSegments.length) return;
      const lines = text.split("\n");
      const segments = readSegments(lines);
      const now = Date.now();
      for (const [uri, at] of this.passedUris) if (now - at > BLANK_TTL_MS) this.passedUris.delete(uri);
      let count = 0;
      for (const index of adSegments) {
        if (!segments[index]) continue;
        const uri = resolveUri(lines[segments[index].uri].trim(), url);
        if (this.isBlankSegment(uri)) continue;
        if (!this.passedUris.has(uri)) count++;
        this.passedUris.set(uri, now);
      }
      if (count) this.emit({ type: "adPassed", count });
    } catch {
      // the diagnostic log is not worth a playlist
    }
  }

  // F-31 (T-606): an exception in Purple's logic, caught by the controller, which gave the player Twitch's own
  // response: its name only (never its message, which can hold a URL), and the ad segments that response hands over
  noteFailure(error: unknown, where: "playlist" | "usher", text?: string, url = "") {
    try {
      const name = typeof (error as any)?.name === "string" ? (error as any).name : typeof error;
      this.emit({ type: "error", name, where });
      if (text != null) this.notePassedAds(text, url);
    } catch {
      // nothing more to do: the player already has Twitch's response
    }
  }

  // debug event (F-17) for the current channel
  private emit(event: Omit<PurpleEvent, "channel">) {
    this.scope.emit?.({ ...event, channel: this.actualChannel });
  }

  setChannel(channelName: string) {
    this.scope.logger(`Loading channel ${channelName}`);
    // F-30: another channel starts with no break
    if (channelName !== this.actualChannel) {
      this.setBlocking(false);
      this.heldBackups.clear();
      // F-60: the sessions told to the page are this channel's
      this.kept.channelChanged();
    }
    this.actualChannel = channelName;
    // F-31: the diagnostic log's load line
    this.emit({ type: "channelLoaded" });

    let currentStream = this.streamList.find((stream) => stream.channelName === channelName);
    if (!currentStream) {
      currentStream = new Stream(channelName, this.scope);
      this.streamList.push(currentStream);
    }
    this.adoptKept();
  }
}

// what a poll gives the player: the playlist, where it comes from (F-24), and, when it is not the live number under its
// newest number (T-832), the newest live segment it holds past a number (T-833: the player's last one; null: all)
// F-31: what a break's start tells the page with adState
type BreakInfo = { kind: "stitched" | "csai"; roll?: string; declared?: number; quality?: string };
// F-31: `adsLeft`: the playlist can still list ad segments (one merged from the page's own with ads: the indexes the
// merge left, in its text; the page's own before the usher: detected); they are counted as passed when not answered blank
// `blank` (F-37): the playlist lists ad segments answered with the blank segment
type Given = { text: string; source: string; newestLive?: (after: number | null) => number | null; adsLeft?: { text: string; indexes?: number[] }; blank?: boolean };
const fromPage = (text: string, newestLive?: (after: number | null) => number | null): Given => ({ text, source: MAIN_SOURCE, newestLive });
// T-831: how long a poll waits for the one before it, when that one has not given its playlist yet (a backup that never
// answers must not hold the polls after it); past the 2 segments a backup takes to answer
export const POLL_TURN_MS = 5000;

const withoutQuery = (url: string) => url.split(/[?#]/)[0];
// F-24: the source of a playlist built from the page's own (as Twitch sent it, edited, merged or blanked)
const MAIN_SOURCE = "page";
// F-62: the source of a playlist built from the channel's live archive
const ARCHIVE_SOURCE = "archive";
