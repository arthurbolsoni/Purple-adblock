import { Stream } from "../stream/stream";
import { Setting } from "./setting.interface";
import { StreamType } from "../stream/interface/stream.enum";
import { Server, StreamUrl, type VariantTarget } from "../stream/interface/stream.types";
import { blankAds, mergeWithBackups, readSegments, resolveUri, stripAdDateranges } from "./m3u8";
import { AdClass, detectAds, isCleanBackup, isStitchedMarker } from "./ad-detector";
import { AdBreak } from "./ad-break";
import { breakDetails } from "./break-info";
import { liveNumberAt, newestLiveContent, newestNumber, sequenceReference, sequenceShift, shiftSequence, type SequenceReference } from "./sequence";
import { parseVariants } from "../stream/master";
import { tokenParams } from "../stream/backup-type";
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

// F-10: how long a type whose backup had ads (or announced its own break) is left out of the chain
export const CONTAMINATED_MS = 5000;
// F-14: how long after the last poll that listed it an ad URI is still answered with the blank segment (as Brave's script)
export const BLANK_TTL_MS = 120_000;
// E6, F-18: wait between pause and play at the break edges unless pausePlayDelayMs sets another; 1500 until soak d
// measured 0 against it (docs/findings/2026-10-08-pause-length.md)
export const PAUSE_PLAY_DELAY_MS = 0;
// F-19: at most one prewarm per this many ms (the page asks for a picture-by-picture master every 8 to 14 min, B-037)
export const PREWARM_MS = 60_000;
// F-34 (T-838): how long a poll with ad segments waits for the backup token requests already in flight (F-19, F-22)
export const PENDING_TOKENS_MS = 2000;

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
  private blankUris = new Map<string, number>(); // F-14: ad URI -> time (ms) of the last poll that listed it
  private givingBlank = false; // F-37: the last playlist given lists ad segments answered blank
  private blankFetched = 0; // F-37: blank segments the player fetched since the last playlist without them
  private passedUris = new Map<string, number>(); // F-31: ad URI the player got as an ad -> time (ms) of the last poll that listed it
  private lastPrewarm = -Infinity; // F-19: time (ms) of the last prewarm
  private pageSequence: SequenceReference | null = null; // F-23: newest live segment of the last page playlist without ads
  private sequenceShifts = new Map<string, number>(); // F-23: backup variant URL (without query) -> shift, for this break
  // F-24, F-28: the last playlist given to the player: where it came from, the newest number given since the last
  // restart (T-833: the player waits past the last number it had, so a playlist that ends below it does not move it
  // back) and the newest live segment the player has (T-832: across playlists, the page's blanked or merged ones too)
  private delivered: { source: string; newest: number; newestLive: number | null } | null = null;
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

  constructor(private readonly scope: WorkerContext) {}

  getQuality = () => this.scope.postMessage({ type: "getQuality" });
  getSettings = () => this.scope.postMessage({ type: "getSettings" });
  pause = () => this.scope.postMessage({ type: "pause" });
  play = () => this.scope.postMessage({ type: "play" });
  // F-15: the page reloads the player and answers with reloadResult
  reload = () => {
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
      const restarted = this.followSequence(given);
      this.afterBlank(given, restarted);
      if (given.adsLeft) this.notePassedAds(given.adsLeft.text, url, given.adsLeft.indexes);
      this.noteClean(given);
      return given.text;
    })();
    this.polling = turn.catch(() => {});
    return turn;
  }

  private async waitFor(poll: Promise<unknown>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([poll, new Promise((resolve) => (timer = setTimeout(resolve, POLL_TURN_MS)))]);
    clearTimeout(timer);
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
  private followSequence(given: Given): boolean {
    const newest = newestNumber(given.text);
    if (newest == null) return false;
    const previous = this.delivered;
    const restart = previous ? this.restartFor(previous, given, newest) : null;
    const after = !previous || restart ? null : previous.newest;
    const own = given.newestLive ? given.newestLive(after) : after == null || newest > after ? liveNumberAt(given.text, newest) : null;
    const carried = !previous || restart || previous.newestLive == null ? own : own == null ? previous.newestLive : Math.max(previous.newestLive, own);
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
    // is ads and is the principal stream
    if (!this.isAds(text, true)) {
      this.setBlocking(false);
      this.scope.logger("Stream is free");
      this.freeStream = false;
      // F-23: the page's numbering outside breaks; inside a break the page's own numbers move (B-054)
      this.pageSequence = sequenceReference(text) ?? this.pageSequence;
      this.sequenceShifts.clear();
      return fromPage(text);
    }
    this.setBlocking(true, () => this.breakInfo(text, url, "stitched"));
    this.emit({ type: "adDetected" });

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
    const types = this.backupPlayerTypes().filter((type) => (this.contaminatedUntil.get(type) ?? 0) <= Date.now());
    // F-34 (T-838): with awaitPendingTokens (default on), the token requests already in flight for types with no
    // master (F-22's at the load, F-19's before a midroll) are waited for, PENDING_TOKENS_MS at most: at a preroll the
    // first poll with ads came 0.76 s after the load and every type had no master yet, so its ads went out blank
    if (this.setting?.awaitPendingTokens !== false) {
      const stream = this.currentStream();
      if (stream) await stream.waitForPending(types.filter((type) => !stream.getStreamByStreamType(type).length), PENDING_TOKENS_MS);
    }
    const rounds = this.setting?.parallelBackupFetch === false ? types.map((type) => [type]) : [types.slice(0, 1), types.slice(1)];
    for (const round of rounds) {
      const backups = await Promise.all(round.map((type) => this.fetchm3u8ByStreamType(type, target)));
      round.forEach((type, i) => this.noteBackup(type, backups[i], dump));
      for (const [i, type] of round.entries()) {
        const backup = backups[i];
        if (!backup.data) {
          // F-31: why this type gave no backup
          this.tried(type, backup.contaminated ? "ads" : backup.status != null ? "status" : "noMaster", backup.status);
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
    return { ...fromPage(this.adMarkers(blanked.text), content), adsLeft, blank: true };
  }

  // F-20 (T-811): with stripAdMarkers (default on), a playlist Purple delivers with blanked ad segments or an announced
  // break loses the ad's DATERANGE lines, which the page's ad UI starts from
  private adMarkers = (text: string) => (this.setting?.stripAdMarkers === false ? text : stripAdDateranges(text));

  // F-09, F-10: what one type's answer leaves for the next polls: a new token when it gave no clean backup, the type
  // left out for CONTAMINATED_MS when its backups had ads; its playlists for the merge (E5)
  private noteBackup(type: string, backup: { data: string | null; dump: string[]; contaminated: boolean }, dump: string[]) {
    if (!backup.data) this.currentStream().createStreamAccess(type, this.integrityToken, tokenParams(type).platform);
    if (backup.dump) dump.push(...backup.dump);
    if (backup.contaminated && !backup.data) this.contaminatedUntil.set(type, Date.now() + CONTAMINATED_MS);
  }

  private useBackup(type: string, variant: StreamUrl | undefined, text: string, source: string): Given {
    // F-10: autoplay and picture-by-picture (360p) are never pinned (T-802: the next midroll started on the 360p master)
    if (type !== StreamType.AUTOPLAY && type !== StreamType.PICTURE) this.pinnedType = type;
    this.emit({ type: "backupUsed", playerType: type, quality: variant?.quality });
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
  backupPlayerTypes(): string[] {
    const types = (this.setting?.backupPlayerTypes ?? DEFAULT_BACKUP_PLAYER_TYPES).filter((type) => type !== StreamType.AUTOPLAY);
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
    return this.setting?.lowQualityFallback === false ? ordered : [...ordered, StreamType.AUTOPLAY];
  }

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
        let response: Response;
        try {
          response = await this.scope.request(streamUrl.url);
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
      } catch (e) {
        this.scope.logger(e);
        this.currentStream().removeServer(server);
        continue;
      }
      dump.push(text);
      // T-204: a backup announcing its own break is dropped like one with ads; its live segments still serve the merge
      if (!isCleanBackup(text)) {
        this.scope.logger("Stream Type: " + accessType + (this.isAds(text) ? " - Ads found" : " - Break announced"));
        this.currentStream().removeServer(server);
        contaminated = true;
        continue;
      } else {
        data = text;
        variant = streamUrl;
        this.scope.logger("Stream Type: " + accessType + " - Free Stream");
        break;
      }

    }

    return { data: data, dump: dump, contaminated, variant, status };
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
    if (channelName !== this.actualChannel) this.setBlocking(false);
    this.actualChannel = channelName;
    // F-31: the diagnostic log's load line
    this.emit({ type: "channelLoaded" });

    let currentStream = this.streamList.find((stream) => stream.channelName === channelName);
    if (!currentStream) {
      currentStream = new Stream(channelName, this.scope);
      this.streamList.push(currentStream);
    }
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
