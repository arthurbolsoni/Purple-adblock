// Defaults in docs/feat.md ("Settings"). Fields after proxyUrl are optional: the userscript sends no settings, and
// the extension only stores the ones its popup or the tests set.
export type Setting = {
  whitelist: string[];
  toggleProxy: boolean;
  proxyUrl: string;
  debug?: boolean;
  backupPlayerTypes?: string[];
  lowQualityFallback?: boolean;
  pinBackupPlayerType?: boolean;
  stripFallback?: boolean;
  forcePopoutToken?: boolean;
  // F-63: logged out, the page's token asked as embed without the device id headers (default on; read in the page)
  embedPageToken?: boolean;
  // F-64: with embedPageToken, logged in too (default on; read in the page)
  embedPageTokenLoggedIn?: boolean;
  reloadAfterAd?: boolean;
  pausePlayDelayMs?: number;
  prewarmBackups?: boolean;
  stripAdMarkers?: boolean;
  pausePlayOnBreaks?: boolean;
  prewarmAtLoad?: boolean;
  alignBackupSequence?: boolean;
  alignByLiveSequence?: boolean;
  restartOnSequenceBack?: boolean;
  restartOnRepeat?: boolean;
  skipBackupBehind?: boolean;
  parallelBackupFetch?: boolean;
  // F-35: site@android and picture-by-picture@android among the backup types (default on)
  androidBackups?: boolean;
  // F-37: the first playlist without blank segments restarts a player that fetched some (default on)
  restartAfterBlank?: boolean;
  // F-34: a poll with ad segments waits for the backup token requests in flight (default on)
  awaitPendingTokens?: boolean;
  // F-38: the ad block Twitch holds after a break's stitched ads is released early (default on)
  earlyAdRelease?: boolean;
  // F-39: the break's state ends on Twitch's live marker after its stitched ads (default on)
  liveMarkerBreakEnd?: boolean;
  // F-40: a backup type whose playlist has ads keeps its token (default on)
  holdBackupTokens?: boolean;
  // F-41: autoplay~anon, autoplay asked without the viewer's Authorization, before autoplay when logged in (default on)
  anonymousAutoplay?: boolean;
  // F-43: channel_home_live and dashboard after site (default on)
  homeBackups?: boolean;
  // F-59: the backups this break found with ads read again when no type is clean, no new token (default on)
  recheckHeldBackups?: boolean;
  // F-60: the backup sessions read without ads kept across a page reload (default on)
  keepBackupSessions?: boolean;
  // F-61: the least time in ms between two new tokens of a type whose backups listed ads (default 30000; 0: off)
  breakTokenIntervalMs?: number;
  // F-62 (T-869): through a break no backup serves without ads, the channel's live archive (default on); and the
  // player restarted when its playlist switches to or from the archive (default on)
  archiveFallback?: boolean;
  archiveRestart?: boolean;
  // F-65: a mark where the numbers of the stream change, in place of F-28's restart; default on
  markStitches?: boolean;
  // F-49: the client-side ad slot's DATERANGE (twitch-maf-ad) out of the playlist given to the player (default on)
  stripAdSlotMarkers?: boolean;
  // F-50: the ad's URLs and verifications emptied in the playlist given to the player (default on)
  scrubAdUrls?: boolean;
  // F-51: read by the page (index.ts): Purple's page hooks answer toString as native functions (default on)
  maskHooks?: boolean;
  // F-52: a backup's playlist request aborted after 8 s (default on)
  backupFetchTimeout?: boolean;
  // F-53: after a break only autoplay could serve, the next break tries autoplay first (default on)
  fastAutoplayFirst?: boolean;
  // F-54: polls in a row with only blank segments before the player is reloaded (default 3; 0: never)
  earlyReloadPolls?: number;
  // read in the page (F-04); the worker counts a client-side break as blocked with it (F-30)
  blockCsai?: boolean;
  // F-29: read by the page (index.ts), not by the worker
  widenBufferRemovals?: boolean;
  // F-33: read by the page (index.ts), not by the worker
  jumpBufferGaps?: boolean;
  // F-36: read by the page (index.ts), not by the worker; default off
  restartStuckPlayer?: boolean;
  // F-44 to F-48: read by the page (index.ts), not by the worker; default on
  decoderNudge?: boolean;
  postBreakWedge?: boolean;
  driftCatchUp?: boolean;
  vodAdBlock?: boolean;
  hideAdOverlays?: boolean;
  // F-55, F-56: read by the page (index.ts), not by the worker; default on
  restoreMuteAfterReload?: boolean;
  guardWorker?: boolean;
  // F-57, F-58: read by the page (index.ts), not by the worker; default on
  resumePausedPlayer?: boolean;
  backgroundResume?: boolean;
  // F-31: the diagnostic log (default on); the worker posts its events for it, the page writes the entries
  diagnostics?: boolean;
};
