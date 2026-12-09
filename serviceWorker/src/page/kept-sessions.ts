// F-60 (T-865): the page's side of the backup sessions kept across a reload (modules/stream/kept-sessions.ts). A worker
// tells the page its channel's backup sessions to keep (backupSessions); the page keeps the newest per channel and
// hands them to the next page: through the content script, which keeps them in the extension's storage and sends them
// back at the next load (keptSessions), or, in the userscript (no content script), in the page's sessionStorage, which
// lasts as long as the tab. Workers get the store at their start (setKeptSessions).
import { isChannel, sanitizeSessions, sanitizeStore, type KeptStore } from "../modules/stream/kept-sessions";

// the userscript's key in the page's sessionStorage
export const KEPT_STORAGE_KEY = "hls-kept-sessions";

export type KeptPageDeps = {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  // to the content script
  post: (message: unknown) => void;
  // to every worker, live and later (WorkerRegistry.broadcast), or to later ones only (remember)
  broadcast: (store: KeptStore) => void;
  remember: (store: KeptStore) => void;
  now: () => number;
};

export function createKeptSessions(deps: KeptPageDeps) {
  let store: KeptStore = {};
  let extension = false;
  let enabled = true;
  try {
    const raw = deps.storage?.getItem(KEPT_STORAGE_KEY);
    if (raw) store = sanitizeStore(JSON.parse(raw), deps.now());
  } catch {
    store = {};
  }
  if (Object.keys(store).length) deps.remember(store);

  const writeLocal = () => {
    try {
      if (Object.keys(store).length) deps.storage?.setItem(KEPT_STORAGE_KEY, JSON.stringify(store));
      else deps.storage?.removeItem(KEPT_STORAGE_KEY);
    } catch {
      // a full or blocked storage keeps nothing
    }
  };

  return {
    // the content script's stored sessions, which it sends at every load (an empty store when it has none or
    // keepBackupSessions is off): it keeps them from now on
    fromExtension(value: unknown) {
      extension = true;
      if (!enabled) return;
      store = sanitizeStore(value, deps.now());
      deps.broadcast(store);
    },
    // keepBackupSessions (default on); off, nothing is kept and the userscript's sessions go
    setEnabled(on: boolean) {
      enabled = on;
      if (on) return;
      store = {};
      if (!extension) writeLocal();
    },
    // a worker's sessions to keep for its channel (an empty list drops the channel)
    fromWorker(channel: unknown, sessions: unknown) {
      if (!enabled || !isChannel(channel)) return;
      const now = deps.now();
      const clean = sanitizeSessions(sessions, now);
      const next: KeptStore = { ...store };
      if (clean.length) next[channel] = { at: now, sessions: clean };
      else delete next[channel];
      store = sanitizeStore(next, now);
      deps.remember(store);
      if (extension) deps.post({ type: "purpleKeptSessions", channel, sessions: clean });
      else writeLocal();
    },
    current: () => store,
  };
}
