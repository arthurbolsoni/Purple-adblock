// F-60 (T-865): backup sessions kept across a page reload. A backup session is a backup master's variants (their media
// playlist URLs); per type, the last one read without ads, else the oldest one the stream still has (read with ads, or
// never read), goes to the page, which keeps it per channel (the extension's storage through the content script; the
// userscript, the page's sessionStorage), and the next page's worker reads it before asking a new token. A token asked
// while the page is in a break is a new session with its own ad (B-068: logged out, 0 of 442), and a reload often
// starts a break on the page (B-045); a session read without ads before the reload stayed so through it (62 of 62
// logged in, 269 of 320 logged out), and a session's own preroll runs on its clock whether it is read or not, its
// playlist with no ad segment 54 to 65 s after its first read (B-071), so an older session with ads is clean sooner
// than a new token.
import { Server, StreamUrl } from "./interface/stream.types";

// how long after its last read without ads (else after its master came) a session is kept: up to 10 minutes unread no
// session began a new preroll at its next read; at 20 minutes and more most did (B-071, session_lifetime_probe.py)
export const KEPT_MAX_AGE_MS = 10 * 60_000;
// a kept session whose newest segment is this much older than the page's newest is dropped at its first read (a URL
// that answers an old playlist)
export const KEPT_STALE_MS = 30_000;
// a media playlist URL is about 1.5 KB: 4 channels of 12 sessions of 6 variants are about 430 KB of storage
export const KEPT_MAX_CHANNELS = 4;
export const KEPT_MAX_SESSIONS = 12;
export const KEPT_MAX_VARIANTS = 12;
// a session's last read sent again to the page after this long, so its age counts from its newest read
export const KEPT_REFRESH_MS = 60_000;

export type KeptVariant = { quality: string; resolution: string; codecs: string; bandwidth: number; url: string };
export type KeptSession = { type: string; variants: KeptVariant[]; at: number };
export type KeptStore = Record<string, { at: number; sessions: KeptSession[] }>;

const CHANNEL = /^[a-z0-9_]{1,25}$/;
const TYPE = /^[a-z_-]{1,30}(?:[~@][a-z_-]{1,20})?$/;
const text = (value: unknown, max: number) => (typeof value === "string" && value.length <= max ? value : null);

// a media playlist URL on Twitch's video hosts
export function isPlaylistUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4000) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".ttvnw.net") && url.pathname.endsWith(".m3u8");
  } catch {
    return false;
  }
}

export const isChannel = (value: unknown): value is string => typeof value === "string" && CHANNEL.test(value);

// the sessions of a message or of storage, with only the fields and sizes expected; older than maxAge (or ahead of now
// by more than a minute) left out
export function sanitizeSessions(value: unknown, now: number, maxAge = KEPT_MAX_AGE_MS): KeptSession[] {
  if (!Array.isArray(value)) return [];
  const out: KeptSession[] = [];
  for (const item of value.slice(0, KEPT_MAX_SESSIONS)) {
    if (!item || typeof item !== "object") continue;
    const { type, variants, at } = item as Record<string, unknown>;
    if (typeof type !== "string" || !TYPE.test(type) || !Array.isArray(variants)) continue;
    if (typeof at !== "number" || !Number.isFinite(at) || at > now + 60_000 || now - at > maxAge) continue;
    const kept: KeptVariant[] = [];
    for (const v of variants.slice(0, KEPT_MAX_VARIANTS)) {
      if (!v || typeof v !== "object" || !isPlaylistUrl((v as any).url)) continue;
      const bandwidth = (v as any).bandwidth;
      kept.push({
        quality: text((v as any).quality, 60) ?? "",
        resolution: text((v as any).resolution, 20) ?? "",
        codecs: text((v as any).codecs, 100) ?? "",
        bandwidth: typeof bandwidth === "number" && Number.isFinite(bandwidth) && bandwidth >= 0 ? bandwidth : 0,
        url: (v as any).url,
      });
    }
    if (kept.length) out.push({ type, variants: kept, at });
  }
  return out;
}

// a store of channels: each with its sessions sanitized, the channels with none left out, the newest KEPT_MAX_CHANNELS
export function sanitizeStore(value: unknown, now: number, maxAge = KEPT_MAX_AGE_MS): KeptStore {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const entries: [string, { at: number; sessions: KeptSession[] }][] = [];
  for (const [channel, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!isChannel(channel) || !entry || typeof entry !== "object") continue;
    const sessions = sanitizeSessions((entry as any).sessions, now, maxAge);
    const at = (entry as any).at;
    if (sessions.length && typeof at === "number" && Number.isFinite(at)) entries.push([channel, { at, sessions }]);
  }
  entries.sort(([, a], [, b]) => b.at - a.at);
  return Object.fromEntries(entries.slice(0, KEPT_MAX_CHANNELS));
}

export const toServer = (session: KeptSession): Server =>
  new Server({ type: session.type, urlList: session.variants.map((v) => new StreamUrl(v)), sig: true, createdAt: session.at, keptUnread: true });

export const fromServer = (server: Server, at: number): KeptSession => ({
  type: server.type,
  variants: server.urlList.slice(0, KEPT_MAX_VARIANTS).map(({ quality, resolution, codecs, bandwidth, url }) => ({ quality, resolution, codecs, bandwidth, url })),
  at,
});

// the newest PROGRAM-DATE-TIME of a playlist, in ms
export function newestDate(playlist: string): number | null {
  let newest: number | null = null;
  for (const line of playlist.split("\n")) {
    if (!line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) continue;
    const time = Date.parse(line.slice("#EXT-X-PROGRAM-DATE-TIME:".length).trim());
    if (Number.isFinite(time) && (newest == null || time > newest)) newest = time;
  }
  return newest;
}

export type KeptRead = "clean" | "ads" | "stale" | "failed";

// The worker's side: the kept sessions of the page's store added to a channel's stream, each read once for staleness,
// and the sessions read without ads told back to the page
export class KeptSessions {
  private store: KeptStore | null = null;
  private adopted = new Set<string>();
  private kept = new WeakSet<Server>();
  private checked = new WeakSet<Server>();
  // per type, this channel's last server read without ads and when
  private clean = new Map<string, { server: Server; at: number }>();
  private told = { signature: "", at: -Infinity };

  setStore(value: unknown, now: number) {
    this.store = sanitizeStore(value, now);
  }

  // the store's sessions of `channel` added to its stream, each first among its type's servers; once per channel, when
  // the store is there. Returns how many were added (a session whose URL the stream already has is not)
  adopt(channel: string, servers: { list: Server[]; add: (server: Server) => void }, now: number): number {
    if (!this.store || this.adopted.has(channel)) return 0;
    this.adopted.add(channel);
    const urls = new Set(servers.list.flatMap((server) => server.urlList.map((variant) => variant.url)));
    let added = 0;
    for (const session of sanitizeSessions(this.store[channel]?.sessions, now).reverse()) {
      if (session.variants.some((variant) => urls.has(variant.url))) continue;
      const server = toServer(session);
      this.kept.add(server);
      servers.add(server);
      added++;
    }
    return added;
  }

  // a kept server's first read: "failed" with no playlist (a failed request), "stale" when its newest segment is
  // KEPT_STALE_MS or more older than the page's newest, else "fresh"; null for any later read and other servers
  firstRead(server: Server, playlist: string | null, pageNewest: number | null): "fresh" | "stale" | "failed" | null {
    if (!this.kept.has(server) || this.checked.has(server)) return null;
    this.checked.add(server);
    server.keptUnread = false;
    if (playlist == null) return "failed";
    const newest = newestDate(playlist);
    return pageNewest != null && newest != null && pageNewest - newest >= KEPT_STALE_MS ? "stale" : "fresh";
  }

  isKept = (server: Server) => this.kept.has(server);

  readClean(type: string, server: Server, now: number) {
    this.clean.set(type, { server, at: now });
  }

  readNotClean(type: string, server: Server) {
    if (this.clean.get(type)?.server === server) this.clean.delete(type);
  }

  channelChanged() {
    this.clean.clear();
    this.told = { signature: "", at: -Infinity };
  }

  // what the page is told, per type of `order` then the others: the session read without ads last that the stream still
  // has, else the type's oldest server (the preroll of a session read with ads ends before a new token's, B-071), KEPT_MAX_AGE_MS
  // old at most, when they changed or KEPT_REFRESH_MS after the last time; null otherwise. An empty list is told once,
  // after a non-empty one
  report(channel: string, list: Server[], order: string[], now: number): { channel: string; sessions: KeptSession[] } | null {
    const rank = (type: string) => (order.includes(type) ? order.indexOf(type) : order.length);
    const picked = new Map<string, { server: Server; at: number }>();
    for (const [type, entry] of this.clean) if (list.includes(entry.server)) picked.set(type, entry);
    const readClean = new Set(picked.keys());
    for (const server of list) {
      if (readClean.has(server.type) || now - server.createdAt > KEPT_MAX_AGE_MS) continue;
      const other = picked.get(server.type);
      if (!other || server.createdAt < other.at) picked.set(server.type, { server, at: server.createdAt });
    }
    const sessions = [...picked]
      .sort(([a], [b]) => rank(a) - rank(b))
      .slice(0, KEPT_MAX_SESSIONS)
      .map(([, { server, at }]) => fromServer(server, at));
    const signature = sessions.map((s) => `${s.type} ${s.variants[0]?.url ?? ""}`).join("\n");
    if (signature === this.told.signature && (!sessions.length || now - this.told.at < KEPT_REFRESH_MS)) return null;
    this.told = { signature, at: now };
    return { channel, sessions };
  }
}
