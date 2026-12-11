import { TwitchService } from "../twitch/twitch.service";
import { StreamType } from "./interface/stream.enum";
import { Server } from "./interface/stream.types";
import { parseVariants } from "./master";
import type { WorkerContext } from "../../scope";
import { tokenParams } from "./backup-type";

// F-62 (T-869): how long a channel's archive (or the lack of one) stands before findArchive asks again
export const ARCHIVE_REFRESH_MS = 10 * 60_000;
export const ARCHIVE_RETRY_MS = 60_000;
export const ARCHIVE_TYPE = "archive";

export class Stream {
  serverList: Server[] = []; //the list of servers links m3u8
  channelName: string; //the channel name
  usherUrl?: string; // F-08: the page's usher request for the channel; backups reuse its path and parameters
  twitchService: TwitchService;
  private pendingAccess = new Map<string, Promise<void>>(); //token requests in flight, by playerType
  // F-62 (T-869): the variants of the channel's live archive (its VOD while Twitch records it); null: none found
  archive: Server | null = null;
  private archiveLookup: Promise<void> | null = null;
  private archiveCheckedAt = -Infinity;

  constructor(
    channelName: string,
    private readonly scope: WorkerContext,
  ) {
    this.channelName = channelName;
    this.twitchService = new TwitchService(scope);
  }

  removeServer(server: Server): void {
    const index = this.serverList.indexOf(server);
    if (index > -1) this.serverList.splice(index, 1);
  }

  //add the variants of a master to the list of servers
  setStreamAccess(text: string, type = "local", sig = true): void {
    const urlList = parseVariants(text);
    // a master without variants (error page, empty body) adds nothing to request later
    if (!urlList.length) return;

    this.serverList.push(new Server({ type: type, urlList: urlList, sig: sig }));
  }

  //create a new stream access; a call while one is in flight for the same playerType waits for it (T-105)
  // `keepFirst` (F-40): the new master replaces the type's masters but the first (its oldest token)
  createStreamAccess(playerType: StreamType | string, integrityToken: string, platform = "web", keepFirst = false): Promise<void> {
    const inFlight = this.pendingAccess.get(playerType);
    if (inFlight) return inFlight;

    const request = this.requestStreamAccess(playerType, integrityToken, platform, keepFirst).finally(() => this.pendingAccess.delete(playerType));
    this.pendingAccess.set(playerType, request);
    return request;
  }

  // F-34 (T-838): the token requests in flight for these types, waited for `ms` at most (each one ends on its own: a
  // failure is told by requestStreamAccess)
  async waitForPending(types: string[], ms: number): Promise<void> {
    const pending = types.map((type) => this.pendingAccess.get(type)).filter((request): request is Promise<void> => !!request);
    if (!pending.length || ms <= 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled(pending), new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
    clearTimeout(timer);
  }

  // F-31: a type whose token request gives no token is "noToken", one whose usher request gives no master "noMaster"
  private async requestStreamAccess(playerType: StreamType | string, integrityToken: string, platform: string, keepFirst = false): Promise<void> {
    let streamDataAccess: { token: string; signature: string };
    try {
      // F-35: the token of <playerType>@<platform> is asked for the playerType; the server keeps the full name
      const params = tokenParams(playerType);
      streamDataAccess = await this.twitchService.playbackAccessToken(this.channelName, params.playerType, integrityToken, platform, playerType, params.anonymous);
    } catch (e) {
      this.scope.logger(e);
      this.tried(playerType, "noToken");
      return;
    }
    try {
      this.scope.logger("New Connection: ", playerType, streamDataAccess.token.includes('"hide_ads":true'));
      const m3u8Text = await this.twitchService.getM3U8(this.channelName, streamDataAccess, this.usherUrl, playerType);
      // the new master replaces the playerType's previous server (F-40: but the first one, with keepFirst; F-60: and a kept
      // session not read yet)
      const previous = this.getStreamByStreamType(playerType);
      const before = this.serverList.length;
      this.setStreamAccess(m3u8Text, playerType);
      if (this.serverList.length > before) previous.slice(keepFirst ? 1 : 0).filter((server) => !server.keptUnread).forEach((server) => this.removeServer(server));
      else this.tried(playerType, "noMaster");
    } catch (e) {
      this.scope.logger(e);
      this.tried(playerType, "noMaster");
    }
  }

  // F-62: the channel's live archive: its id (GQL), its token and its master. Asked again ARCHIVE_REFRESH_MS after one was
  // found, ARCHIVE_RETRY_MS after none was; a call while one is in flight waits for it
  findArchive(integrityToken: string, now = Date.now()): Promise<void> {
    if (this.archiveLookup) return this.archiveLookup;
    if (now - this.archiveCheckedAt < (this.archive ? ARCHIVE_REFRESH_MS : ARCHIVE_RETRY_MS)) return Promise.resolve();
    this.archiveCheckedAt = now;
    this.archiveLookup = this.lookupArchive(integrityToken).finally(() => (this.archiveLookup = null));
    return this.archiveLookup;
  }

  // F-62: an archive whose playlist is gone (403, 404) is dropped until the next lookup
  dropArchive(): void {
    this.archive = null;
  }

  private async lookupArchive(integrityToken: string): Promise<void> {
    let found: Server | null = null;
    try {
      const id = await this.twitchService.liveArchive(this.channelName, integrityToken);
      if (id) {
        const access = await this.twitchService.vodAccessToken(id, integrityToken);
        const urlList = parseVariants(await this.twitchService.getVodM3U8(id, access, this.usherUrl));
        if (urlList.length) found = new Server({ type: ARCHIVE_TYPE, urlList, sig: true });
      }
    } catch (e) {
      this.scope.logger(e);
    }
    this.archive = found;
    this.scope.emit?.({ type: "archiveFound", channel: this.channelName, ok: found != null });
  }

  private tried(playerType: string, outcome: "noToken" | "noMaster") {
    this.scope.emit?.({ type: "backupTried", channel: this.channelName, playerType, outcome });
  }

  getStreamByStreamType(accessType: StreamType | string): Server[] {
    //filter all server by type
    const servers = this.serverList.filter((x) => x.type == accessType);
    if (!servers) return [];

    return servers;
  }
}
