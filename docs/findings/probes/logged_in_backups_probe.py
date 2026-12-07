# Probe, 2026-11-27 (T-838, T-840, #113). Four parts, Firefox through e2e/firefox.py (PURPLE_FIREFOX): backups (also
# with --combos), conflict, usher and midroll.
#
# backups: on the logged-in test profile (firefox.LOGIN_PROFILE), record mode (no Purple: the page's player gets
# Twitch's breaks as they are), each channel is opened and, from the page, every backup player type of F-09 asks for a
# PlaybackAccessToken with three sets of headers at the same moment:
#   A  the headers of the page's own GQL requests (Authorization, Client-Integrity, device id, client version and
#      session), as Purple sends them (F-05) and as Brave's scriptlet does (gqlRequest)
#   B  the same without Authorization
#   C  Client-ID alone (B-031)
# Each token's master (usher, v2 path) gives a variant (height 480, else the first), whose media playlist is asked every
# ROUND_S for ROUNDS rounds: the ad segments it lists (EXTINF title other than "live", or a twitch-stitched-ad
# DATERANGE). Also each round: the page's ad overlay. Written: the token's boolean flags and whether it names a user (no
# token, signature or id), statuses, GraphQL error texts, ad and live segment counts.
#
# conflict: Purple's build alone on a page with no other preload than a listener for Purple's diagnostic entries
# (the recorder is left out: it wraps fetch and XHR itself); after a load, the page's diagnostic entries (load,
# conflict, token) and the source text of the page's fetch and XMLHttpRequest.prototype.open at that moment.
#
# usher (2026-11-27, later): the page's own usher request is read from inside its workers (a Worker wrapper in the
# page, record mode, no recorder); at each load each type's token (the page's headers) asks for its master four ways:
#   page     the page's usher query with token, sig and p replaced, as Purple does (F-08) and as Brave's scriptlet does
#   noPsid   the same without play_session_id
#   noAcmb   the same without acmb
#   minimal  the parameters of the backups part
# and each master's playlist is read every ROUND_S for ROUNDS rounds, as above. No token, sig or session id is written.
#
# With --combos the backups part asks every type with platform web, android and ios (the page's headers only); a row's
# type is then <playerType>@<platform>, and the token's own `platform` is kept with its flags.
#
# Run: PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox python -u docs/findings/probes/logged_in_backups_probe.py \
#        backups|conflict|usher|midroll [--profile login|login-copy|temp] [--minutes N] [--out DIR] /channel ...
# --profile login-copy (T-843, 2026-12-06): a temporary copy of the logged-in profile without its saved session,
# deleted at the end, so several runs go at once (Firefox opens a profile in one process only).
# Output: JSONL under DIR (default ~/purple-recordings/<date>-t838/), one summary line per load on stdout.
import argparse, asyncio, datetime, json, os, shutil, sys, tempfile, time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', '..', 'e2e'))
import lib
import firefox
import twitch_selectors as sel

ROUNDS, ROUND_S = 8, 5
TYPES = [('site', 'web'), ('popout', 'web'), ('frontpage', 'web'), ('mobile_web', 'web'), ('embed', 'web'),
         ('picture-by-picture', 'web'), ('autoplay', 'android')]

# the headers of the page's GQL requests, kept as they go (record mode: nothing else wraps fetch before it but the
# recorder, which only reads edge.ads.twitch.tv answers)
CAPTURE = """() => {
  const keep = ["authorization", "client-integrity", "x-device-id", "device-id", "client-version", "client-session-id"];
  window.__probeHeaders = {};
  const read = (headers) => {
    if (!headers) return;
    const entries = headers instanceof Headers ? [...headers.entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
    for (const [name, value] of entries) if (keep.includes(String(name).toLowerCase()) && value) window.__probeHeaders[String(name).toLowerCase()] = String(value);
  };
  const native = window.fetch;
  window.fetch = function (input, init) {
    try {
      const url = String((input && input.url) || input);
      if (url.startsWith("https://gql.twitch.tv/")) read((init && init.headers) || (input && input.headers));
    } catch (e) {}
    return native.apply(this, arguments);
  };
}"""

DIAG = """() => {
  window.__probeDiag = [];
  window.addEventListener('message', (event) => {
    if (event.source === window && event.data && event.data.type === 'purpleDiag' && Array.isArray(event.data.entries)) {
      for (const entry of event.data.entries) if (window.__probeDiag.length < 500) window.__probeDiag.push(entry);
    }
  });
}"""

SETUP = """(async () => {
  const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
  const HASH = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
  const page = window.__probeHeaders || {};
  const sets = {
    A: Object.assign({}, page),
    B: Object.fromEntries(Object.entries(page).filter(([k]) => k !== "authorization")),
    C: {},
  };
  const flags = (value) => {
    try {
      const t = JSON.parse(value);
      const out = Object.fromEntries(Object.entries(t).filter(([k, v]) => typeof v === "boolean"));
      out.namesUser = t.user_id != null && t.user_id !== "";
      out.player_type = t.player_type;
      out.platform = t.platform;
      return out;
    } catch (e) { return null; }
  };
  const token = async (set, playerType, platform) => {
    const headers = Object.assign({}, sets[set], { "Client-ID": CLIENT_ID });
    const body = { operationName: "PlaybackAccessToken", variables: { isLive: true, login: CHANNEL, isVod: false, vodID: "", playerType, platform },
                   extensions: { persistedQuery: { version: 1, sha256Hash: HASH } } };
    try {
      const response = await fetch("https://gql.twitch.tv/gql", { method: "POST", headers, body: JSON.stringify(body) });
      let answer = null;
      try { answer = await response.json(); } catch (e) {}
      const access = answer && ((answer.data && answer.data.streamPlaybackAccessToken) || answer.streamPlaybackAccessToken);
      return { status: response.status, errors: ((answer && answer.errors) || []).map((e) => String(e.message).slice(0, 100)),
               access: access && access.value ? { value: access.value, signature: access.signature } : null,
               flags: access && access.value ? flags(access.value) : null };
    } catch (e) { return { status: 0, errors: [String(e).slice(0, 100)], access: null, flags: null }; }
  };
  const master = async (access) => {
    const p = Math.floor(Math.random() * 1e7);
    const url = "https://usher.ttvnw.net/api/v2/channel/hls/" + encodeURIComponent(CHANNEL) + ".m3u8?allow_source=true&fast_bread=true&p=" + p +
      "&platform=web&player_backend=mediaplayer&playlist_include_framerate=true&reassignments_supported=true&supported_codecs=h264" +
      "&transcode_mode=cbr_v1&sig=" + encodeURIComponent(access.signature) + "&token=" + encodeURIComponent(access.value);
    try {
      const response = await fetch(url);
      const text = await response.text();
      const lines = text.split("\\n");
      const variants = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
          const name = (lines[i].match(/RESOLUTION=(\\d+x\\d+)/) || [])[1] || (lines[i].match(/VIDEO="([^"]*)"/) || [])[1] || "?";
          const uri = (lines[i + 1] || "").trim();
          if (uri && !uri.startsWith("#")) variants.push({ name, uri });
        }
      }
      const pick = variants.find((v) => v.name.endsWith("x480")) || variants[0] || null;
      return { status: response.status, variants: variants.map((v) => v.name), pick };
    } catch (e) { return { status: 0, variants: [], pick: null, error: String(e).slice(0, 100) }; }
  };
  window.__probeBackups = [];
  const out = [];
  await Promise.all(Object.keys(sets).filter((set) => !COMBOS || set === "A").flatMap((set) => TYPES.map(async ([playerType, platform]) => {
    const t = await token(set, playerType, platform);
    const label = COMBOS ? playerType + "@" + platform : playerType;
    const row = { set, playerType: label, tokenStatus: t.status, errors: t.errors, flags: t.flags };
    if (t.access) {
      const m = await master(t.access);
      row.masterStatus = m.status; row.variants = m.variants; row.variant = m.pick ? m.pick.name : null;
      if (m.pick) window.__probeBackups.push({ set, playerType: label, uri: m.pick.uri });
    }
    out.push(row);
  })));
  return { headers: Object.keys(page).sort(), rows: out };
})()"""

ROUND = """(async () => {
  const ads = (text) => {
    const lines = text.split("\\n");
    let ad = 0, live = 0, stitched = /CLASS="twitch-stitched-ad"/.test(text), title = null;
    for (const line of lines) {
      if (line.startsWith("#EXTINF")) title = (line.split(",")[1] || "").trim();
      else if (line && !line.startsWith("#")) { if (title === "live") live++; else ad++; title = null; }
    }
    return { ad, live, stitched };
  };
  const overlay = !!document.querySelector(AD_OVERLAY);
  const rows = await Promise.all((window.__probeBackups || []).map(async (b) => {
    try {
      const response = await fetch(b.uri);
      const text = await response.text();
      return Object.assign({ set: b.set, playerType: b.playerType, status: response.status }, ads(text));
    } catch (e) { return { set: b.set, playerType: b.playerType, status: 0, error: String(e).slice(0, 100) }; }
  }));
  return { overlay, rows };
})()"""


async def read_async(browser, expression):
    """the value of a promise-returning expression (Firefox.read stringifies before awaiting)"""
    value = await browser.tab.evaluate(f'(async () => JSON.stringify(await ({expression})))()')
    return json.loads(value) if isinstance(value, str) else None


def summary(setup, rounds):
    """per header set: the types whose playlist listed ad segments in any round, of those that gave one"""
    out = {}
    for set_name in 'ABC':
        typed = [r for r in setup['rows'] if r['set'] == set_name]
        with_playlist = {r['playerType'] for r in typed if r.get('variant')}
        with_ads = {row['playerType'] for rnd in rounds for row in rnd['rows'] if row['set'] == set_name and (row.get('ad') or row.get('stitched'))}
        clean_last = {row['playerType'] for row in (rounds[-1]['rows'] if rounds else []) if row['set'] == set_name and not row.get('ad') and not row.get('stitched') and row.get('status') == 200}
        out[set_name] = {'tokens': sum(1 for r in typed if r.get('flags')), 'playlists': len(with_playlist), 'withAds': sorted(with_ads),
                         'cleanLastRound': sorted(clean_last),
                         'serverAds': sorted({str(r['flags'].get('server_ads')) for r in typed if r.get('flags')}),
                         'namesUser': sorted({str(r['flags'].get('namesUser')) for r in typed if r.get('flags')}),
                         'errors': sorted({e for r in typed for e in r.get('errors', [])})}
    return out


async def backups(args, out):
    browser = await firefox.Firefox.launch(build=None, preloads=[CAPTURE], profile=args.profile_dir)
    try:
        channels = list(args.channels)
        if args.directory:
            await browser.navigate('https://www.twitch.tv/directory/all')
            await asyncio.sleep(8)
            cards = await browser.read(f"[...document.querySelectorAll({json.dumps(sel.DIRECTORY_CARD)})].map((a) => a.getAttribute('href')).slice(0, 40)") or []
            channels += [c for c in cards if c and c.count('/') == 1][: args.directory]
        for channel in channels:
            name = channel.strip('/')
            await browser.navigate('https://www.twitch.tv/' + name)
            started = time.time()
            headers = None
            while time.time() - started < 20:
                await asyncio.sleep(1)
                headers = await browser.read("Object.keys(window.__probeHeaders || {})")
                if headers and 'authorization' in headers and await browser.read(f"!!document.querySelector('video')"):
                    break
            await asyncio.sleep(2)
            overlay_at_load = await browser.read(f"!!document.querySelector({json.dumps(sel.AD_OVERLAY)})")
            types = [[t, p] for t, _ in TYPES for p in ('web', 'android', 'ios')] if args.combos else TYPES
            setup = await read_async(browser, SETUP.replace('CHANNEL', json.dumps(name)).replace('TYPES', json.dumps(types)).replace('COMBOS', 'true' if args.combos else 'false'))
            if not setup:
                print(json.dumps({'channel': name, 'error': 'setup failed'}))
                continue
            rounds = []
            for i in range(ROUNDS):
                rnd = await read_async(browser, ROUND.replace('AD_OVERLAY', json.dumps(sel.AD_OVERLAY)))
                if rnd:
                    rnd['round'] = i
                    rnd['wall'] = time.time()
                    rounds.append(rnd)
                await asyncio.sleep(ROUND_S)
            record = {'channel': name, 'wall': started, 'profile': args.profile, 'overlayAtLoad': overlay_at_load,
                      'overlayRounds': [r['overlay'] for r in rounds], 'setup': setup, 'rounds': rounds}
            with open(os.path.join(out, 'backups.jsonl'), 'a', encoding='utf-8') as f:
                f.write(json.dumps(record) + '\n')
            print(json.dumps({'channel': name, 'headers': setup['headers'], 'pageAd': [overlay_at_load] + record['overlayRounds'],
                              'sets': summary(setup, rounds)}), flush=True)
    finally:
        await browser.close()


async def conflict(args, out):
    lib.RECORDER = ''
    browser = await firefox.Firefox.launch(preloads=[DIAG], profile=args.profile_dir)
    try:
        for channel in args.channels:
            await browser.navigate('https://www.twitch.tv/' + channel.strip('/'))
            await asyncio.sleep(25)
            state = await browser.read("""({
              diag: (window.__probeDiag || []).filter((e) => ['load', 'conflict', 'token'].includes(e && e.type)),
              fetch: String(window.fetch).slice(0, 400),
              fetchNative: /\\[native code\\]/.test(Function.prototype.toString.call(window.fetch)),
              open: String(XMLHttpRequest.prototype.open).slice(0, 400),
              openNative: /\\[native code\\]/.test(Function.prototype.toString.call(XMLHttpRequest.prototype.open)),
              worker: String(window.Worker).slice(0, 120),
            })""")
            record = {'channel': channel.strip('/'), 'profile': args.profile, 'wall': time.time(), **(state or {})}
            with open(os.path.join(out, 'conflict.jsonl'), 'a', encoding='utf-8') as f:
                f.write(json.dumps(record) + '\n')
            print(json.dumps(record)[:2000], flush=True)
    finally:
        await browser.close()


# a Worker wrapper: each worker the page creates gets, ahead of its script, a fetch wrapper that posts the URL of its
# usher requests to the page (BroadcastChannel, same origin as the page's blob workers)
USHER_CAPTURE = """() => {
  window.__probeUsher = [];
  const channel = new BroadcastChannel('probe-usher');
  channel.onmessage = (event) => { if (window.__probeUsher.length < 50) window.__probeUsher.push(event.data); };
  const prefix = "(() => { const c = new BroadcastChannel('probe-usher'); const f = self.fetch; self.fetch = function (input, init) { try { const u = String((input && input.url) || input); if (u.includes('usher.ttvnw.net') && u.includes('/channel/hls/')) c.postMessage(u); } catch (e) {} return f.apply(this, arguments); }; })();\\n";
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(url, options) {
      let script = null;
      try {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', String(url), false);
        xhr.send();
        if (xhr.status === 200) script = xhr.responseText;
      } catch (e) {}
      if (script == null) { super(url, options); return; }
      super(URL.createObjectURL(new Blob([prefix + script], { type: 'text/javascript' })), options);
    }
  };
}"""

USHER_SETUP = """(async () => {
  const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
  const HASH = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
  const pageUrl = (window.__probeUsher || []).filter((u) => u.includes("/" + CHANNEL + ".m3u8")).pop();
  if (!pageUrl) return { error: "no page usher" };
  const page = new URL(pageUrl);
  const keys = [...page.searchParams.keys()].sort();
  const build = (access, how) => {
    if (how === "minimal") {
      return "https://usher.ttvnw.net/api/v2/channel/hls/" + encodeURIComponent(CHANNEL) + ".m3u8?allow_source=true&fast_bread=true&p=" + Math.floor(Math.random() * 1e7) +
        "&platform=web&player_backend=mediaplayer&playlist_include_framerate=true&reassignments_supported=true&supported_codecs=h264" +
        "&transcode_mode=cbr_v1&sig=" + encodeURIComponent(access.signature) + "&token=" + encodeURIComponent(access.value);
    }
    const url = new URL(pageUrl);
    url.searchParams.set("token", access.value);
    url.searchParams.set("sig", access.signature);
    url.searchParams.set("p", String(Math.floor(Math.random() * 1e7)));
    if (how === "noPsid") url.searchParams.delete("play_session_id");
    if (how === "noAcmb") url.searchParams.delete("acmb");
    return url.toString();
  };
  const headers = Object.assign({}, window.__probeHeaders || {}, { "Client-ID": CLIENT_ID });
  const token = async (playerType, platform) => {
    const body = { operationName: "PlaybackAccessToken", variables: { isLive: true, login: CHANNEL, isVod: false, vodID: "", playerType, platform },
                   extensions: { persistedQuery: { version: 1, sha256Hash: HASH } } };
    try {
      const answer = await (await fetch("https://gql.twitch.tv/gql", { method: "POST", headers, body: JSON.stringify(body) })).json();
      const access = answer && answer.data && answer.data.streamPlaybackAccessToken;
      return access && access.value ? access : null;
    } catch (e) { return null; }
  };
  const pick = async (url) => {
    try {
      const response = await fetch(url);
      const lines = (await response.text()).split("\\n");
      const variants = [];
      for (let i = 0; i < lines.length; i++) if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
        const name = (lines[i].match(/RESOLUTION=(\\d+x\\d+)/) || [])[1] || "?";
        const uri = (lines[i + 1] || "").trim();
        if (uri && !uri.startsWith("#")) variants.push({ name, uri });
      }
      return { status: response.status, pick: variants.find((v) => v.name.endsWith("x480")) || variants[0] || null };
    } catch (e) { return { status: 0, pick: null }; }
  };
  window.__probeBackups = [];
  const rows = [];
  await Promise.all(TYPES.map(async ([playerType, platform]) => {
    const access = await token(playerType, platform);
    if (!access) { rows.push({ playerType, token: false }); return; }
    await Promise.all(["page", "noPsid", "noAcmb", "minimal"].map(async (how) => {
      const m = await pick(build(access, how));
      rows.push({ playerType, set: how, masterStatus: m.status, variant: m.pick ? m.pick.name : null });
      if (m.pick) window.__probeBackups.push({ set: how, playerType, uri: m.pick.uri });
    }));
  }));
  return { keys, hasPsid: page.searchParams.has("play_session_id"), hasAcmb: page.searchParams.has("acmb"), rows };
})()"""


async def usher(args, out):
    lib.RECORDER = ''
    browser = await firefox.Firefox.launch(build=None, preloads=[CAPTURE, USHER_CAPTURE], profile=args.profile_dir)
    try:
        channels = list(args.channels)
        if args.directory:
            await browser.navigate('https://www.twitch.tv/directory/all')
            await asyncio.sleep(8)
            cards = await browser.read(f"[...document.querySelectorAll({json.dumps(sel.DIRECTORY_CARD)})].map((a) => a.getAttribute('href')).slice(0, 60)") or []
            channels += [c for c in cards if c and c.count('/') == 1][: args.directory]
        for channel in channels:
            name = channel.strip('/')
            await browser.navigate('https://www.twitch.tv/' + name)
            started = time.time()
            while time.time() - started < 20:
                await asyncio.sleep(1)
                if await browser.read(f"(window.__probeUsher || []).some((u) => u.includes('/{name}.m3u8'))"):
                    break
            await asyncio.sleep(2)
            overlay_at_load = await browser.read(f"!!document.querySelector({json.dumps(sel.AD_OVERLAY)})")
            setup = await read_async(browser, USHER_SETUP.replace('CHANNEL', json.dumps(name)).replace('TYPES', json.dumps(TYPES)))
            if not setup or setup.get('error'):
                print(json.dumps({'channel': name, 'error': (setup or {}).get('error', 'setup failed')}), flush=True)
                continue
            rounds = []
            for i in range(ROUNDS):
                rnd = await read_async(browser, ROUND.replace('AD_OVERLAY', json.dumps(sel.AD_OVERLAY)))
                if rnd:
                    rnd['round'] = i
                    rnd['wall'] = time.time()
                    rounds.append(rnd)
                await asyncio.sleep(ROUND_S)
            record = {'channel': name, 'wall': started, 'profile': args.profile, 'overlayAtLoad': overlay_at_load,
                      'overlayRounds': [r['overlay'] for r in rounds], 'setup': setup, 'rounds': rounds}
            with open(os.path.join(out, 'usher.jsonl'), 'a', encoding='utf-8') as f:
                f.write(json.dumps(record) + '\n')
            grid = {}
            for rnd in rounds:
                for row in rnd['rows']:
                    grid.setdefault(row['set'], {}).setdefault(row['playerType'], []).append(bool(row.get('ad') or row.get('stitched')))
            print(json.dumps({'channel': name, 'pageAd': [overlay_at_load] + record['overlayRounds'], 'psid': setup['hasPsid'], 'acmb': setup['hasAcmb'],
                              'withAds': {k: sorted(t for t, v in grid[k].items() if any(v)) for k in sorted(grid)}}), flush=True)
    finally:
        await browser.close()


# midroll (T-840): one channel watched for --minutes. At the start every type gets a token ("old") whose playlist is
# read every ROUND_S from then on; when the page's ad overlay shows (a midroll), every type gets a new token ("new")
# and both are read every ROUND_S until 30 s after the overlay is gone. A token whose playlist stops answering gets a
# new one, counted as old again from then. Written per read: overlay, and per type and set whether the playlist lists
# ad segments. The output file is midroll-<profile>-<channel>.jsonl; --tag adds a suffix (a second run on a channel).
# since B-063: site and picture-by-picture also with platform android and ios
MIDROLL_EXTRA = [('site', 'android'), ('picture-by-picture', 'android'), ('site', 'ios'), ('picture-by-picture', 'ios')]
# T-845 (--more): the shapes other blockers ask since 2026-11-26 (site with platform ps4 and ps5; the channel home
# page's and the creator dashboard's players), and some types asked without the page's Authorization (anon: a token
# that names no viewer, as chardido/twizen-adblock asks its backups)
MIDROLL_MORE = [('site', 'ps4'), ('site', 'ps5'), ('channel_home_live', 'web'), ('dashboard', 'web'),
                ('site', 'web', 'anon'), ('picture-by-picture', 'web', 'anon'), ('autoplay', 'android', 'anon'), ('site', 'ps4', 'anon')]
MIDROLL_SETUP = """(async (set) => {
  const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
  const HASH = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
  const headers = Object.assign({}, window.__probeHeaders || {}, { "Client-ID": CLIENT_ID });
  const one = async ([playerType, platform, anon]) => {
    try {
      const body = { operationName: "PlaybackAccessToken", variables: { isLive: true, login: CHANNEL, isVod: false, vodID: "", playerType, platform },
                     extensions: { persistedQuery: { version: 1, sha256Hash: HASH } } };
      const sent = Object.assign({}, headers);
      if (anon) for (const key of Object.keys(sent)) if (key.toLowerCase() === "authorization") delete sent[key];
      const answer = await (await fetch("https://gql.twitch.tv/gql", { method: "POST", headers: sent, body: JSON.stringify(body) })).json();
      const access = answer && answer.data && answer.data.streamPlaybackAccessToken;
      if (!access || !access.value) return null;
      const url = "https://usher.ttvnw.net/api/v2/channel/hls/" + encodeURIComponent(CHANNEL) + ".m3u8?allow_source=true&fast_bread=true&p=" + Math.floor(Math.random() * 1e7) +
        "&platform=web&player_backend=mediaplayer&playlist_include_framerate=true&reassignments_supported=true&supported_codecs=h264" +
        "&transcode_mode=cbr_v1&sig=" + encodeURIComponent(access.signature) + "&token=" + encodeURIComponent(access.value);
      const lines = (await (await fetch(url)).text()).split("\\n");
      const variants = [];
      for (let i = 0; i < lines.length; i++) if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
        const name = (lines[i].match(/RESOLUTION=(\\d+x\\d+)/) || [])[1] || "?";
        const uri = (lines[i + 1] || "").trim();
        if (uri && !uri.startsWith("#")) variants.push({ name, uri });
      }
      const pick = variants.find((v) => v.name.endsWith("x480")) || variants[0];
      // a type asked with another platform than its own is <playerType>@<platform>
      const label = (platform === (playerType === "autoplay" ? "android" : "web") ? playerType : playerType + "@" + platform) + (anon ? "~anon" : "");
      // T-843: whether the token names the viewer (asked logged in)
      let namesUser = null;
      try { const t = JSON.parse(access.value); namesUser = t.user_id != null && t.user_id !== ""; } catch (e) {}
      return pick ? { set, playerType: label, uri: pick.uri, since: Date.now(), namesUser } : null;
    } catch (e) { return null; }
  };
  const got = (await Promise.all(TYPES.map(one))).filter(Boolean);
  window.__probeBackups = (window.__probeBackups || []).filter((b) => b.set !== set).concat(got);
  return { tokens: got.length, authorization: !!headers.authorization, namesUser: got.filter((b) => b.namesUser).length };
})(SET)"""

# T-845 (--fresh): when the page's ad overlay shows, a fresh token for each of FRESH_TYPES every FRESH_EVERY_MS, for
# FRESH_WAVES waves, each fresh playlist read every second FRESH_POLLS times: per read its ad and live segment counts
# and the PROGRAM-DATE-TIME of each live segment, to see how long a new session lists live segments before its own
# ad and whether fresh sessions in turn cover a break
FRESH_TYPES = [('site', 'web'), ('popout', 'web'), ('autoplay', 'android'), ('site', 'ps4'),
               ('autoplay', 'android', 'anon'), ('site', 'ps4', 'anon')]
FRESH_WAVES, FRESH_EVERY_MS, FRESH_POLLS = 8, 6000, 10
FRESH_JS = """(() => {
  if (window.__probeFreshRun && !window.__probeFreshDone) return 0;
  window.__probeFresh = window.__probeFresh || [];
  window.__probeFreshDone = false;
  const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
  const HASH = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
  const headers = Object.assign({}, window.__probeHeaders || {}, { "Client-ID": CLIENT_ID });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const start = Date.now();
  const parse = (text) => {
    let ad = 0, live = 0, title = null, date = null;
    const dates = [];
    for (const line of text.split("\\n")) {
      if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) date = Date.parse(line.slice(25));
      else if (line.startsWith("#EXTINF")) title = (line.split(",")[1] || "").trim();
      else if (line && !line.startsWith("#")) {
        if (title === "live") { live++; if (date) dates.push(date); } else ad++;
        title = null; date = null;
      }
    }
    return { ad, live, stitched: /CLASS="twitch-stitched-ad"/.test(text), dates };
  };
  const uriFor = async ([playerType, platform, anon]) => {
    const body = { operationName: "PlaybackAccessToken", variables: { isLive: true, login: CHANNEL, isVod: false, vodID: "", playerType, platform },
                   extensions: { persistedQuery: { version: 1, sha256Hash: HASH } } };
    const sent = Object.assign({}, headers);
    if (anon) for (const key of Object.keys(sent)) if (key.toLowerCase() === "authorization") delete sent[key];
    const answer = await (await fetch("https://gql.twitch.tv/gql", { method: "POST", headers: sent, body: JSON.stringify(body) })).json();
    const access = answer && answer.data && answer.data.streamPlaybackAccessToken;
    if (!access || !access.value) return null;
    const url = "https://usher.ttvnw.net/api/v2/channel/hls/" + encodeURIComponent(CHANNEL) + ".m3u8?allow_source=true&fast_bread=true&p=" + Math.floor(Math.random() * 1e7) +
      "&platform=web&player_backend=mediaplayer&playlist_include_framerate=true&reassignments_supported=true&supported_codecs=h264" +
      "&transcode_mode=cbr_v1&sig=" + encodeURIComponent(access.signature) + "&token=" + encodeURIComponent(access.value);
    const lines = (await (await fetch(url)).text()).split("\\n");
    const variants = [];
    for (let i = 0; i < lines.length; i++) if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
      const name = (lines[i].match(/RESOLUTION=(\\d+x\\d+)/) || [])[1] || "?";
      const uri = (lines[i + 1] || "").trim();
      if (uri && !uri.startsWith("#")) variants.push({ name, uri });
    }
    const pick = variants.find((v) => v.name.endsWith("x480")) || variants[0];
    return pick ? pick.uri : null;
  };
  const watch = async (type, wave) => {
    const label = (type[1] === (type[0] === "autoplay" ? "android" : "web") ? type[0] : type[0] + "@" + type[1]) + (type[2] ? "~anon" : "");
    const t0 = Date.now();
    let uri = null;
    try { uri = await uriFor(type); } catch (e) {}
    if (!uri) { window.__probeFresh.push({ type: label, wave, at: t0 - start, wall: t0, error: "token" }); return; }
    for (let i = 0; i < POLLS; i++) {
      try {
        const read = parse(await (await fetch(uri)).text());
        window.__probeFresh.push(Object.assign({ type: label, wave, at: Date.now() - start, wall: Date.now(), sinceToken: Date.now() - t0 }, read));
      } catch (e) {}
      await sleep(1000);
    }
  };
  window.__probeFreshRun = (async () => {
    const tasks = [];
    for (let wave = 0; wave < WAVES; wave++) {
      for (const type of TYPES) tasks.push(watch(type, wave));
      await sleep(EVERY);
    }
    await Promise.all(tasks);
    window.__probeFreshDone = true;
  })();
  return 1;
})()"""
FRESH_TAKE = "(async () => (window.__probeFresh || []).splice(0))()"


def fresh_js(name):
    return (FRESH_JS.replace('CHANNEL', json.dumps(name)).replace('TYPES', json.dumps(FRESH_TYPES))
            .replace('WAVES', str(FRESH_WAVES)).replace('EVERY', str(FRESH_EVERY_MS)).replace('POLLS', str(FRESH_POLLS)))


async def take_fresh(browser, path, channel, number):
    records = await read_async(browser, FRESH_TAKE) or []
    if records:
        with open(path, 'a', encoding='utf-8') as f:
            for record in records:
                f.write(json.dumps({'channel': channel, 'break': number, **record}) + '\n')


async def midroll(args, out):
    browser = await firefox.Firefox.launch(build=None, preloads=[CAPTURE], profile=args.profile_dir)
    path = os.path.join(out, f'midroll-{args.profile}-{args.channels[0].strip("/")}{args.tag}.jsonl')
    fresh_path = os.path.join(out, f'fresh-{args.profile}-{args.channels[0].strip("/")}{args.tag}.jsonl')
    try:
        name = args.channels[0].strip('/')
        await browser.navigate('https://www.twitch.tv/' + name)
        await asyncio.sleep(12)
        types = TYPES + MIDROLL_EXTRA + (MIDROLL_MORE if args.more else [])
        setup = lambda which: read_async(browser, MIDROLL_SETUP.replace('CHANNEL', json.dumps(name)).replace('TYPES', json.dumps(types)).replace('SET', json.dumps(which)))
        print(json.dumps({'channel': name, 'old': await setup('old')}), flush=True)
        end = time.time() + args.minutes * 60
        in_break, quiet_since, breaks = False, None, 0
        while time.time() < end:
            rnd = await read_async(browser, ROUND.replace('AD_OVERLAY', json.dumps(sel.AD_OVERLAY)))
            if not rnd:
                await asyncio.sleep(ROUND_S)
                continue
            rnd['wall'] = time.time()
            # a token whose playlist stops answering: a new one, still counted as old
            if any(r['set'] == 'old' and r.get('status') not in (200, None) for r in rnd['rows']):
                await setup('old')
            if rnd['overlay'] and not in_break:
                in_break, breaks = True, breaks + 1
                if args.fresh:
                    rnd['fresh'] = await read_async(browser, fresh_js(name))
                rnd['newTokens'] = await setup('new')
                print(json.dumps({'channel': name, 'breakStart': time.strftime('%H:%M:%S'), 'new': rnd['newTokens']}), flush=True)
            if in_break:
                quiet_since = None if rnd['overlay'] else (quiet_since or time.time())
                if quiet_since and time.time() - quiet_since > 30:
                    in_break = False
                    await read_async(browser, "(async () => { window.__probeBackups = (window.__probeBackups || []).filter((b) => b.set !== 'new'); return 1; })()")
                    print(json.dumps({'channel': name, 'breakEnd': time.strftime('%H:%M:%S')}), flush=True)
            if args.fresh:
                await take_fresh(browser, fresh_path, name, breaks)
            rnd['inBreak'] = in_break
            with open(path, 'a', encoding='utf-8') as f:
                f.write(json.dumps(rnd) + '\n')
            await asyncio.sleep(ROUND_S)
        print(json.dumps({'channel': name, 'breaks': breaks}), flush=True)
    finally:
        await browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('part', choices=['backups', 'conflict', 'usher', 'midroll'])
    parser.add_argument('channels', nargs='*')
    parser.add_argument('--profile', choices=['login', 'login-copy', 'temp'], default='login')
    parser.add_argument('--combos', action='store_true', help='backups: every type with platform web, android and ios, the page\'s headers only')
    parser.add_argument('--tag', default='', help='midroll: suffix of the output file')
    parser.add_argument('--fresh', action='store_true', help='midroll: at each break fresh tokens in waves, each playlist read every second (FRESH_TYPES)')
    parser.add_argument('--more', action='store_true', help='midroll: also MIDROLL_MORE (site with ps4 and ps5, channel_home_live, dashboard, some types without Authorization)')
    parser.add_argument('--minutes', type=float, default=40, help='midroll: how long to watch the channel')
    parser.add_argument('--directory', type=int, default=0, help='backups: also this many channels from the directory')
    parser.add_argument('--out', default=os.path.expanduser(f'~/purple-recordings/{datetime.date.today()}-t838'))
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    args.profile_dir = firefox.LOGIN_PROFILE if args.profile == 'login' else None
    if args.profile == 'login-copy':
        # without the saved session (its restored tab discards the context the driver holds); with the cookies alone
        # twitch.tv's own client dropped the login within 3 minutes, the token still valid
        args.profile_dir = tempfile.mkdtemp(prefix='purple-login-copy-')
        shutil.copytree(firefox.LOGIN_PROFILE, args.profile_dir, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('lock', '.parentlock', 'parent.lock', 'cache2', 'startupCache',
                                                      'sessionstore.jsonlz4', 'sessionstore-backups', 'sessionCheckpoints.json'))
    try:
        asyncio.run({'backups': backups, 'conflict': conflict, 'usher': usher, 'midroll': midroll}[args.part](args, args.out))
    finally:
        if args.profile == 'login-copy':
            shutil.rmtree(args.profile_dir, ignore_errors=True)


main()
