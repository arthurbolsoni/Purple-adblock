# Probe, 2026-12-10: which requests give a playlist without ads while the page is in a stitched break, and whether the
# volume of tokens and ads on this machine changes the ads Twitch gives. Record mode (no Purple: the page's player gets
# Twitch's breaks as they are). Firefox (e2e/firefox.py, PURPLE_FIREFOX) or Brave (e2e/lib.py, PURPLE_BROWSER).
#
# A combination is a player type, a platform, a header set, a Client-ID, a player backend and the usher request:
#   page       the page's own GQL headers (Authorization when logged in, Client-Integrity, device id, session)
#   anon       the same without Authorization (logged in only)
#   signedOut  without Authorization, Client-Integrity and Client-Session-Id, a random X-Device-Id of its own
#   bare       the Client-ID header alone (web, android, ios, tv or mobile Client-ID)
#   backend    mediaplayer (the persisted query) or another (the full query with $playerBackend)
#   usher      the v2 path (the page's) or v1, with the page's parameters, some replaced (usherParams)
#
#   survey   every combination of SURVEY_TYPES x SURVEY_PLATFORMS (page set), then the known types with every header
#            set, Client-ID and backend: the token's status and errors, its flags (booleans and a few named fields;
#            no id, ip or name), the master's status, variants and EXT-X-TWITCH-INFO keys (no ip, id or node), and its
#            480p playlist read at once and 30 s later (a session's own preroll)
#   watch    on live channels for --minutes, in phases: light (SENTINEL only) for --light-before minutes, heavy (every
#            WATCH combination, and the survey's combinations whose token flags differ from site@web's) for --heavy,
#            light again to the end. Per combination: a steady session read every round; a pool asked every POOL_S
#            outside a break and read only in breaks; fresh sessions asked at a break's first round and FRESH_AGAIN_S
#            later. In a break also every variant of the steady site@web session (audio only included) and the
#            channel's archive being recorded (the VOD of the live broadcast). The channel changes after a break ends
#            (+AFTER_S) and after --idle minutes with none (a new load may bring a preroll).
#   burst    PROBES (four combinations) asked every --probe-every seconds through every phase, whether each new
#            session's first playlist has its own preroll; in the heavy phase a burst of --burst-size tokens every
#            --burst-every minutes (the volume question)
#   prerolls a new temporary Firefox profile every --every seconds, one channel load each (the directory's top channels
#            in turn), whether the page's first playlists list ads (the control for the volume question)
#   order    one page on a channel whose new sessions start with their own preroll; autoplay@android asked alone, at
#            once with an embed@web session, 5 to 40 s after one, 5 s before one, twelve in a row, and other
#            combinations alone, each step --quiet seconds after the last token (whether a session's own preroll depends
#            on the sessions asked around it)
#   prebreak a new temporary profile per load; at the page's own preroll one arm in turn: autoplay@android alone (the
#            page's headers, another device id, the Client-ID alone, 20 and 35 s into the break), autoplay@web alone,
#            embed@web 35 s into the break, the four PROBES at once, the watch arm's combinations at once; each session
#            read until the page's break ends
#   pagetoken a new temporary profile per load on channels that gave a preroll at every load; the page's own
#            PlaybackAccessToken request rewritten, one variant per load in turn: control (untouched), embed (playerType
#            embed), strip (no device id, Client-Integrity or Client-Session-Id, credentials omitted), embedStrip (both);
#            --variants r6: control, popout (Purple's F-12), popoutStrip, embedStrip, embedNoDevice (embed without the
#            device id only), embedOmit (embed without cookies only);
#            whether the load played and its first playlists listed a preroll, then the page's ads for --watch seconds
#   prebreak arms bareEmbed (embed, autoplay@android and site with the Client-ID alone, in the page) and pyBare (the
#            same from Python, another connection from the same address) with --arms
#   cold     no browser and no page: on the channels given, new sessions asked from Python with the Client-ID alone,
#            one every --quiet seconds: autoplay@android, embed@web, site@web and autoplay@android again (the order
#            turns per channel); each playlist read at once and every 5 s for 20 s (a session's own preroll with no
#            page of this machine on the channel)
#
# Run: PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox ~/.venvs/purple-e2e/bin/python -u \
#        docs/findings/probes/free_stream_probe.py survey|watch|prerolls [--browser firefox|brave] [--profile temp|login-copy] ...
#      ~/.venvs/purple-e2e/bin/python docs/findings/probes/free_stream_probe.py summary <files> ...
# Output under --out (~/purple-recordings/<date>-free-streams): <mode>-<browser>-<profile><tag>.jsonl, and for watch
# raw-<browser>-<profile><tag>.jsonl.gz with the text of every playlist read without ad segments and of each session's
# first read. No token, signature, device or session id is written to the jsonl files.
import argparse, asyncio, collections, datetime, gzip, json, os, random, re, shutil, sys, tempfile, time, urllib.parse, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'e2e'))
import reload_tokens_probe as base  # noqa: E402

ROUND_S, POOL_S, FRESH_AGAIN_S, AFTER_S, BREAK_GAP_S = 5, 240, 30, 45, 15
WEB_CID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'


def combo(type_, platform, set_='page', cid='web', backend='mediaplayer', usher='v2', usher_params=None):
    return {'type': type_, 'platform': platform, 'set': set_, 'cid': cid, 'backend': backend, 'usher': usher,
            'usherParams': usher_params or {}}


def label(c):
    out = f"{c['type']}@{c['platform']}/{c['set']}"
    if c['cid'] != 'web':
        out += f"/cid-{c['cid']}"
    if c['backend'] != 'mediaplayer':
        out += f"/{c['backend']}"
    if c['usher'] != 'v2':
        out += f"/usher-{c['usher']}"
    for k, v in sorted(c['usherParams'].items()):
        out += f'/{k}={v}'
    return out


KNOWN_TYPES = ['site', 'embed', 'popout', 'frontpage', 'mobile_web', 'autoplay', 'picture-by-picture', 'channel_home_live', 'dashboard']
SURVEY_TYPES = KNOWN_TYPES + ['thunderdome', 'pulsar', 'squad', 'watch_party', 'onboarding', 'clips', 'creator_dashboard', 'moderator_view']
SURVEY_PLATFORMS = ['web', 'android', 'ios', 'ps4', 'ps5', 'switch', 'xbox', 'xboxone', 'tvos', 'android_tv', 'web_tv', 'roku', 'firetv']
SURVEY_SETS = [('page', 'web'), ('anon', 'web'), ('signedOut', 'web'), ('bare', 'web'), ('bare', 'android'), ('bare', 'ios'),
               ('bare', 'tv'), ('bare', 'mobile')]
SURVEY_BACKENDS = ['html5', 'mediaplayer-hls', 'web']

SENTINEL = [combo('picture-by-picture', 'web'), combo('autoplay', 'android', 'anon'), combo('autoplay', 'android'),
            combo('embed', 'web'), combo('site', 'web', 'signedOut')]
WATCH = [
    combo('site', 'web'), combo('embed', 'web'), combo('popout', 'web'), combo('frontpage', 'web'), combo('mobile_web', 'web'),
    combo('picture-by-picture', 'web'), combo('channel_home_live', 'web'), combo('dashboard', 'web'),
    combo('autoplay', 'android'), combo('site', 'android'), combo('site', 'ios'), combo('picture-by-picture', 'android'),
    combo('autoplay', 'android', 'anon'), combo('picture-by-picture', 'web', 'anon'),
    combo('site', 'web', 'signedOut'), combo('picture-by-picture', 'web', 'signedOut'), combo('autoplay', 'android', 'signedOut'),
    combo('site', 'web', 'bare'), combo('site', 'android', 'bare', 'android'), combo('site', 'ios', 'bare', 'ios'),
    combo('site', 'web', 'bare', 'tv'), combo('site', 'web', 'bare', 'mobile'),
    combo('site', 'web', backend='html5'), combo('embed', 'web', backend='html5'),
    combo('site', 'web', usher='v1'), combo('site', 'web', usher_params={'platform': 'android'}),
    combo('site', 'web', usher_params={'player_type': 'embed'}), combo('site', 'web', usher_params={'supported_codecs': 'av1,h265,h264'}),
]

FS_COMMON = r"""
  const CIDS = { web: "kimne78kx3ncx6brgo4mv6wki5h1ko", android: "kd1unb4b3q4t58fwlpcbzcbnm76a8fp", ios: "851cqzxpb9bqu9z6galo155du",
                 tv: "ue6666qo983tsx6so1t0vnawi233wa", mobile: "r8s4dac0uhzifbpu9sjdiwzctle17ff" };
  const HASH = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
  const QUERY = "query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!, $playerBackend: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: $playerBackend, playerType: $playerType}) @include(if: $isLive) { value signature __typename } videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: $playerBackend, playerType: $playerType}) @include(if: $isVod) { value signature __typename }}";
  const page = window.__probeHeaders || {};
  window.__fsUris = window.__fsUris || {};
  const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const headersOf = (c) => {
    const cid = { "Client-ID": CIDS[c.cid] || CIDS.web };
    if (c.set === "bare") return cid;
    const base = Object.assign({}, page);
    if (c.set === "anon") delete base.authorization;
    if (c.set === "signedOut") {
      for (const name of ["authorization", "client-integrity", "client-session-id", "device-id"]) delete base[name];
      base["x-device-id"] = randomId();
    }
    return Object.assign(base, cid);
  };
  const NAMED = ["player_type", "platform", "version", "geoblock_reason", "role", "user_country"];
  const info = (value) => {
    try {
      const t = JSON.parse(value);
      const out = {};
      for (const [k, v] of Object.entries(t)) {
        if (typeof v === "boolean" || typeof v === "number" && !/id|expires|time/i.test(k)) out[k] = v;
        else if (NAMED.includes(k) && v != null && typeof v !== "object") out[k] = String(v).slice(0, 40);
        else if (v && typeof v === "object" && !Array.isArray(v))
          for (const [k2, v2] of Object.entries(v)) if (typeof v2 === "boolean") out[k + "." + k2] = v2;
      }
      out.namesUser = t.user_id != null && t.user_id !== "";
      return out;
    } catch (e) { return null; }
  };
  const token = async (c, vodID) => {
    const backend = c.backend || "mediaplayer";
    const variables = { isLive: !vodID, login: vodID ? "" : CHANNEL, isVod: !!vodID, vodID: vodID || "", playerType: c.type, platform: c.platform };
    const body = backend === "mediaplayer"
      ? { operationName: "PlaybackAccessToken", variables, extensions: { persistedQuery: { version: 1, sha256Hash: HASH } } }
      : { operationName: "PlaybackAccessToken_Template", query: QUERY, variables: Object.assign({ playerBackend: backend }, variables) };
    try {
      const response = await fetch("https://gql.twitch.tv/gql", { method: "POST", headers: headersOf(c), body: JSON.stringify(body) });
      let answer = null;
      try { answer = await response.json(); } catch (e) {}
      const data = answer && (answer.data || answer);
      const access = data && (vodID ? data.videoPlaybackAccessToken : data.streamPlaybackAccessToken);
      return { status: response.status, errors: ((answer && answer.errors) || []).map((e) => String(e.message).slice(0, 120)),
               access: access && access.value ? { value: access.value, signature: access.signature } : null,
               info: access && access.value ? info(access.value) : null };
    } catch (e) { return { status: 0, errors: [String(e).slice(0, 120)], access: null, info: null }; }
  };
  const DROP_INFO = /IP|ID$|-ID|USER|NODE|CLUSTER|ORIGIN|TIME|COUNTRY|SERVING/;
  const master = async (c, access, vodID) => {
    const path = vodID ? "https://usher.ttvnw.net/vod/" + vodID + ".m3u8"
      : "https://usher.ttvnw.net/api/" + (c.usher === "v1" ? "" : "v2/") + "channel/hls/" + encodeURIComponent(CHANNEL) + ".m3u8";
    const params = Object.assign({ allow_source: "true", allow_audio_only: "true", fast_bread: "true", p: String(Math.floor(Math.random() * 1e7)),
      platform: "web", player_backend: "mediaplayer", playlist_include_framerate: "true", reassignments_supported: "true",
      supported_codecs: "h264", transcode_mode: "cbr_v1" }, c.usherParams || {}, { sig: access.signature, token: access.value });
    try {
      const response = await fetch(path + "?" + new URLSearchParams(params));
      const text = await response.text();
      const lines = text.split("\n");
      const variants = [];
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
        const resolution = (lines[i].match(/RESOLUTION=(\d+x\d+)/) || [])[1] || null;
        const group = (lines[i].match(/VIDEO="([^"]+)"/) || lines[i].match(/IVS-NAME="([^"]+)"/) || [])[1] || resolution || "audio";
        const codecs = (lines[i].match(/CODECS="([^"]+)"/) || [])[1] || null;
        const uri = (lines[i + 1] || "").trim();
        if (uri && !uri.startsWith("#")) variants.push({ group, resolution, codecs, uri });
      }
      const twitchInfo = {};
      const line = lines.find((l) => l.startsWith("#EXT-X-TWITCH-INFO:"));
      if (line) for (const m of line.slice(19).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) if (!DROP_INFO.test(m[1])) twitchInfo[m[1]] = m[2].replace(/"/g, "").slice(0, 40);
      const unavailable = (text.match(/com\.amazon\.ivs\.unavailable-media",VALUE="([^"]+)"/) || [])[1] || null;
      const pick = variants.find((v) => (v.resolution || "").endsWith("x480")) || variants.find((v) => v.resolution) || variants[0] || null;
      return { status: response.status, variants, pick, twitchInfo, unavailable: unavailable ? unavailable.length : 0 };
    } catch (e) { return { status: 0, variants: [], pick: null, twitchInfo: {}, unavailable: 0 }; }
  };
"""

# sessions asked at once, ITEMS = [[key, combo, vodID or null, allVariants]]: token, master, the 480p URI kept in the
# page (and every variant under "var <group>" for allVariants)
SESSIONS = r"""(async () => {""" + FS_COMMON + r"""
  return await Promise.all(ITEMS.map(async ([key, c, vod, all]) => {
    const t = await token(c, vod);
    const out = { key, tokenStatus: t.status, errors: t.errors, info: t.info, askedAt: Date.now() };
    if (!t.access) return out;
    const m = await master(c, t.access, vod);
    if (m.pick) window.__fsUris[key] = m.pick.uri;
    if (all) for (const v of m.variants) window.__fsUris["var " + v.group] = v.uri;
    return Object.assign(out, { masterStatus: m.status, variants: m.variants.map((v) => [v.group, v.resolution, v.codecs]),
                                twitchInfo: m.twitchInfo, unavailable: m.unavailable, picked: m.pick ? m.pick.group : null });
  }));
})()"""

ARCHIVE = r"""(async () => {""" + FS_COMMON + r"""
  const query = 'query { user(login: ' + JSON.stringify(CHANNEL) + ') { videos(first: 1, type: ARCHIVE, sort: TIME) { edges { node { id status createdAt } } } } }';
  try {
    const response = await fetch("https://gql.twitch.tv/gql", { method: "POST", headers: headersOf({ set: "page", cid: "web" }), body: JSON.stringify({ query }) });
    const answer = await response.json();
    const edge = (((((answer || {}).data || {}).user || {}).videos || {}).edges || [])[0];
    return edge ? { id: edge.node.id, status: edge.node.status, createdAt: edge.node.createdAt } : { id: null, errors: ((answer || {}).errors || []).map((e) => e.message) };
  } catch (e) { return { id: null, errors: [String(e).slice(0, 100)] }; }
})()"""

READ = r"""(async () => {
  window.__fsCount = window.__fsCount || {};
  const now = Date.now();
  return await Promise.all(KEYS.map(async (key) => {
    const uri = (window.__fsUris || {})[key];
    if (!uri) return { key, status: -1 };
    const first = !window.__fsCount[key];
    window.__fsCount[key] = (window.__fsCount[key] || 0) + 1;
    try {
      const response = await fetch(uri);
      const text = await response.text();
      let ad = 0, live = 0, title = null, newest = null;
      for (const line of text.split("\n")) {
        if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) newest = Date.parse(line.slice(25));
        else if (line.startsWith("#EXTINF")) title = (line.split(",")[1] || "").trim();
        else if (line && !line.startsWith("#")) { if (title === "live" || title === "") live++; else ad++; title = null; }
      }
      const rolls = [...new Set([...text.matchAll(/X-TV-TWITCH-AD-ROLL-TYPE="([^"]+)"/g)].map((m) => m[1]))];
      const sequence = Number((text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] ?? -1);
      const stitched = /CLASS="twitch-stitched-ad"/.test(text);
      const row = { key, status: response.status, ad, live, rolls, stitched, sequence, ageS: newest ? Math.round((now - newest) / 100) / 10 : null,
                    ended: text.includes("#EXT-X-ENDLIST"), maf: text.includes("twitch-maf-ad") };
      if (first || (response.status === 200 && ad === 0)) row.text = text;
      return row;
    } catch (e) { return { key, status: 0, error: String(e).slice(0, 80) }; }
  }));
})()"""

PAGE = r"""(() => {
  const since = Date.now() - ROUND_MS;
  const seen = (window.__probePage || []).filter((o) => o.at >= since);
  return { pageAds: seen.some((o) => o.ad > 0), pageAdSegments: Math.max(0, ...seen.map((o) => o.ad)),
           pageRolls: [...new Set(seen.map((o) => o.roll).filter(Boolean))], pageSeen: seen.length,
           pageLive: Math.max(0, ...seen.map((o) => o.live)), path: location.pathname };
})()"""


class FirefoxPage:
    @classmethod
    async def launch(cls, profile_dir, extra=()):
        import firefox
        import lib
        lib.RECORDER = ''
        self = cls()
        self.browser = await firefox.Firefox.launch(build=None, preloads=[base.CAPTURE, base.PAGE_CAPTURE, *extra], profile=profile_dir)
        return self

    async def navigate(self, url):
        await self.browser.navigate(url)

    async def read(self, expression):
        return await self.browser.read(expression)

    async def read_async(self, expression):
        try:
            return await base.read_async(self.browser, expression)
        except Exception:
            return None

    async def close(self):
        await self.browser.close()


class BravePage:
    @classmethod
    async def launch(cls, profile_dir, extra=()):
        import lib
        import nodriver as uc
        lib.RECORDER = ''
        self = cls()
        self.lib = lib
        self.session = await lib.launch('record', profile=profile_dir, warm_up=False)
        for source in (base.CAPTURE, base.PAGE_CAPTURE, *extra):
            await self.session.tab.send(uc.cdp.page.add_script_to_evaluate_on_new_document(source='(' + source + ')();'))
        return self

    async def navigate(self, url):
        await self.session.navigate(url)

    async def read(self, expression):
        try:
            return await self.lib.read(self.session.tab, expression)
        except Exception:
            return None

    read_async = read

    async def close(self):
        await self.session.close()


def live_channels(count=200):
    """live channels from GQL with the Client-ID alone: the top 30 of the directory, then the top streams of the top 30
    categories (GQL gives at most 30 per list)"""
    def gql(query):
        request = urllib.request.Request('https://gql.twitch.tv/gql', data=json.dumps({'query': query}).encode(),
                                         headers={'Client-ID': WEB_CID, 'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.loads(response.read())
    logins = []
    try:
        edges = (((gql('query { streams(first: 30) { edges { node { broadcaster { login } } } } }').get('data') or {}).get('streams') or {}).get('edges')) or []
        logins += [e['node']['broadcaster']['login'] for e in edges if (e.get('node') or {}).get('broadcaster')]
        games = (((gql('query { games(first: 30) { edges { node { streams(first: 8) { edges { node { broadcaster { login } } } } } } } }')
                   .get('data') or {}).get('games') or {}).get('edges')) or []
        for game in games:
            for e in ((game['node'].get('streams') or {}).get('edges')) or []:
                if (e.get('node') or {}).get('broadcaster'):
                    logins.append(e['node']['broadcaster']['login'])
    except Exception as e:
        print(json.dumps({'error': f'channel list: {e}'}), flush=True)
    return list(dict.fromkeys(logins))[:count]


class Out:
    def __init__(self, args, mode):
        name = f'{mode}-{args.browser}-{args.profile}{args.tag}'
        self.path = os.path.join(args.out, name + '.jsonl')
        self.raw = gzip.open(os.path.join(args.out, f'raw-{args.browser}-{args.profile}{args.tag}.jsonl.gz'), 'at') if mode == 'watch' else None

    def write(self, record):
        record.setdefault('wall', time.time())
        # the text of a session's first read, and of the reads without ads while the page is in a break (or just after)
        texts = {}
        keep = record.get('type') != 'round' or record.get('inBreak') or record.get('afterBreak')
        for row in record.get('rows') or []:
            if 'text' in row:
                text = row.pop('text')
                if keep or row.get('firstRead'):
                    texts[row['key']] = text
        with open(self.path, 'a', encoding='utf-8') as f:
            f.write(json.dumps(record) + '\n')
        if self.raw and texts:
            self.raw.write(json.dumps({'wall': record['wall'], 'channel': record.get('channel'), 'inBreak': record.get('inBreak'),
                                       'texts': texts}) + '\n')
            self.raw.flush()

    def close(self):
        if self.raw:
            self.raw.close()


async def open_page(args, extra=()):
    profile_dir = None
    if args.profile == 'login-copy':
        import firefox
        profile_dir = tempfile.mkdtemp(prefix='purple-login-copy-')
        shutil.copytree(firefox.LOGIN_PROFILE, profile_dir, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('lock', '.parentlock', 'parent.lock', 'cache2', 'startupCache',
                                                      'sessionstore.jsonlz4', 'sessionstore-backups', 'sessionCheckpoints.json'))
    elif args.browser == 'brave':
        profile_dir = tempfile.mkdtemp(prefix='purple-brave-free-')
    page = await (BravePage if args.browser == 'brave' else FirefoxPage).launch(profile_dir, extra)
    return page, profile_dir


async def load_channel(page, channel, logged_in):
    await page.navigate('https://www.twitch.tv/' + channel)
    return await base.wait_page(page, logged_in) is not None


async def ask_many(page, channel, items):
    """items: [(key, combo, vod id or None, all variants)], asked at once; one row per item"""
    js = SESSIONS.replace('CHANNEL', json.dumps(channel)).replace('ITEMS', json.dumps([list(i) for i in items]))
    rows = await page.read_async(js) or []
    by_key = {r.get('key'): r for r in rows}
    return [by_key.get(i[0]) or {'key': i[0], 'error': 'failed'} for i in items]


async def ask(page, channel, key, c, vod=None, all_variants=False):
    return (await ask_many(page, channel, [(key, c, vod, all_variants)]))[0]


async def survey(args):
    out = Out(args, 'survey')
    page, profile_dir = await open_page(args)
    logged_in = args.profile != 'temp'
    try:
        channels = [c.strip('/') for c in args.channel] or live_channels(40)[args.slot::args.slots]
        channel = None
        for name in channels:
            if await load_channel(page, name, logged_in):
                channel = name
                break
        if not channel:
            print(json.dumps({'error': 'no channel loaded'}), flush=True)
            return
        print(json.dumps({'survey': channel, 'out': out.path}), flush=True)
        combos = [combo(t, p) for t in SURVEY_TYPES for p in SURVEY_PLATFORMS]
        combos += [combo(t, p, s, cid) for t in KNOWN_TYPES for p in ('web', 'android') for s, cid in SURVEY_SETS
                   if (s, cid) != ('page', 'web') and (s != 'anon' or logged_in)]
        combos += [combo(t, 'web', backend=b) for t in KNOWN_TYPES for b in SURVEY_BACKENDS]
        for i in range(0, len(combos), 8):
            batch = combos[i:i + 8]
            for c, row in zip(batch, await ask_many(page, channel, [(label(c), c, None, False) for c in batch])):
                out.write({'type': 'survey', 'channel': channel, 'profile': args.profile, 'browser': args.browser, 'combo': c, 'label': label(c), **row})
            if i % 80 == 0:
                print(json.dumps({'done': i, 'of': len(combos)}), flush=True)
            await asyncio.sleep(1)
        # the first read of each session that gave a playlist, and one 30 s later: a session's own preroll
        keys = await page.read("Object.keys(window.__fsUris || {})") or []
        for when in ('first', 'later'):
            rows = await page.read_async(READ.replace('KEYS', json.dumps(keys))) or []
            page_state = await page.read(PAGE.replace('ROUND_MS', str(ROUND_S * 1000))) or {}
            out.write({'type': 'surveyRead', 'when': when, 'channel': channel, **page_state, 'rows': [{k: v for k, v in r.items() if k != 'text'} for r in rows]})
            if when == 'first':
                await asyncio.sleep(30)
    finally:
        await page.close()
        out.close()
        if profile_dir:
            shutil.rmtree(profile_dir, ignore_errors=True)


def survey_extras(paths, logged_in):
    """combinations from survey files whose token flags differ from site@web/page's, and the labels whose token failed"""
    reference, rows = None, []
    for path in paths:
        for line in open(path, encoding='utf-8'):
            r = json.loads(line)
            if r.get('type') != 'survey':
                continue
            rows.append(r)
            if r['label'] == 'site@web/page' and r.get('info'):
                reference = {k: v for k, v in r['info'].items() if k not in ('player_type', 'platform')}
    failed = {r['label'] for r in rows if not r.get('info')}
    extras, seen = [], set()
    for r in rows:
        if not r.get('info') or r.get('masterStatus') != 200 or (r['combo']['set'] == 'anon' and not logged_in):
            continue
        flags = {k: v for k, v in r['info'].items() if k not in ('player_type', 'platform')}
        signature = json.dumps(flags, sort_keys=True)
        if reference is not None and flags != reference and signature not in seen:
            seen.add(signature)
            extras.append(r['combo'])
    return extras[:12], failed


async def watch(args):
    out = Out(args, 'watch')
    page, profile_dir = await open_page(args)
    logged_in = args.profile != 'temp'
    extras, failed = survey_extras(args.survey, logged_in) if args.survey else ([], set())
    heavy = [c for c in WATCH + extras if label(c) not in failed and (c['set'] != 'anon' or logged_in)]
    sentinel = [c for c in SENTINEL if label(c) not in failed and (c['set'] != 'anon' or logged_in)]
    started = time.time()
    end = started + args.minutes * 60

    def phase(now):
        minute = (now - started) / 60
        return 'light-before' if minute < args.light_before else 'heavy' if minute < args.light_before + args.heavy else 'light-after'

    out.write({'type': 'start', 'profile': args.profile, 'browser': args.browser, 'heavy': [label(c) for c in heavy],
               'sentinel': [label(c) for c in sentinel], 'lightBefore': args.light_before, 'heavyMinutes': args.heavy})
    channels = [c.strip('/') for c in args.channel] or live_channels()[args.slot::args.slots]
    visits = 0
    try:
        while time.time() < end and channels:
            channel = channels[visits % len(channels)]
            visits += 1
            if visits % len(channels) == 0 and not args.channel:
                channels = live_channels()[args.slot::args.slots] or channels
            if not await load_channel(page, channel, logged_in):
                out.write({'type': 'skip', 'channel': channel})
                continue
            loaded = time.time()
            current = phase(loaded)
            combos = heavy if current == 'heavy' else sentinel
            sessions = {}  # key -> {'kind', 'label', 'created', 'last'}

            async def make(kind, cs, all_variants_label=None):
                """one session per combination, asked at once; kind: steady, pool<n>, fresh<k>a, fresh<k>b"""
                now = time.time()
                items = [(f'{kind} {label(c)}', c, None, label(c) == all_variants_label) for c in cs]
                for (key, c, _, _), row in zip(items, await ask_many(page, channel, items)):
                    plain = kind.rstrip('ab') if kind.startswith('fresh') else kind
                    sessions[key] = {'kind': ''.join(ch for ch in plain if not ch.isdigit()), 'label': label(c), 'created': now, 'last': None}
                    out.write({'type': 'session', 'channel': channel, 'phase': current, 'kind': sessions[key]['kind'], 'name': kind,
                               'label': label(c), 'combo': c, **row})

            vod = await page.read_async(ARCHIVE.replace('CHANNEL', json.dumps(channel))) or {}
            out.write({'type': 'visit', 'channel': channel, 'phase': current, 'archive': vod, 'combos': len(combos)})
            await make('steady', combos + ([combo('site', 'web')] if 'site@web/page' not in [label(c) for c in combos] else []), 'site@web/page')
            if vod.get('id') and vod.get('status') == 'RECORDING':
                row = await ask(page, channel, 'vod', combo('site', 'web'), vod=vod['id'])
                sessions['vod'] = {'kind': 'vod', 'label': 'vod', 'created': time.time(), 'last': None}
                out.write({'type': 'session', 'channel': channel, 'phase': current, 'kind': 'vod', 'label': 'vod', **row})
            variant_keys = [k for k in (await page.read("Object.keys(window.__fsUris || {})") or []) if k.startswith('var ')]
            for k in variant_keys:
                sessions[k] = {'kind': 'variant', 'label': k, 'created': time.time(), 'last': None}
            breaks, in_break, last_ads, break_first, last_pool, fresh_again, leave_at = 0, False, 0.0, 0.0, time.time(), False, None
            pools = 0
            while time.time() < end:
                now = time.time()
                state = await page.read(PAGE.replace('ROUND_MS', str(ROUND_S * 1000))) or {}
                if state.get('pageAds'):
                    last_ads = now
                was = in_break
                in_break = bool(last_ads) and now - last_ads < BREAK_GAP_S
                if in_break and not was:
                    breaks += 1
                    break_first, fresh_again = now, False
                    await make(f'fresh{breaks}a', combos)
                elif in_break and not fresh_again and now - break_first >= FRESH_AGAIN_S:
                    fresh_again = True
                    await make(f'fresh{breaks}b', combos)
                if not in_break and now - last_pool >= POOL_S:
                    pools += 1
                    last_pool = now
                    await make(f'pool{pools}', combos)
                    for key in [k for k, s in sessions.items() if s['kind'] == 'pool' and not k.startswith(f'pool{pools} ') and not k.startswith(f'pool{pools - 1} ')]:
                        del sessions[key]
                near = in_break or (last_ads and now - last_ads < AFTER_S)
                due = [k for k, s in sessions.items()
                       if s['kind'] == 'steady' or (near and (s['kind'] in ('fresh', 'variant', 'vod') or (s['kind'] == 'pool' and s['created'] < break_first)))]
                read_at = time.time()
                rows = await page.read_async(READ.replace('KEYS', json.dumps(due))) if due else []
                for row in rows or []:
                    s = sessions.get(row['key'])
                    if not s:
                        continue
                    row['kind'], row['label'] = s['kind'], s['label']
                    row['unreadS'] = round(read_at - (s['last'] or s['created']), 1)
                    row['ageOfSessionS'] = round(read_at - s['created'], 1)
                    row['firstRead'] = s['last'] is None
                    s['last'] = read_at
                out.write({'type': 'round', 'wall': read_at, 'channel': channel, 'phase': current, 'inBreak': in_break, 'afterBreak': bool(near and not in_break),
                           'break': breaks if in_break else None, 'sinceLoadS': round(read_at - loaded, 1), **state, 'rows': rows or []})
                # leave after a break (+AFTER_S) or after --idle minutes with none
                if last_ads and not in_break and now - last_ads >= AFTER_S:
                    break
                if not breaks and now - loaded >= args.idle * 60:
                    break
                if phase(now) != current and not in_break:
                    break
                await asyncio.sleep(max(0.5, ROUND_S - (time.time() - now)))
            out.write({'type': 'leave', 'channel': channel, 'breaks': breaks, 'stayedS': round(time.time() - loaded)})
    finally:
        await page.close()
        out.close()
        if profile_dir:
            shutil.rmtree(profile_dir, ignore_errors=True)


PROBES = [combo('site', 'web'), combo('site', 'web', 'signedOut'), combo('embed', 'web'), combo('autoplay', 'android')]
BURST_POOL = [combo(t, p) for t in KNOWN_TYPES for p in ('web', 'android')] + [combo('site', 'web', 'signedOut'), combo('site', 'web', 'bare')]


async def burst(args):
    """PROBES asked every --probe-every seconds through every phase, their first playlist read 3 s later (a session's
    own preroll or not); in the heavy phase a burst of --burst-size tokens (BURST_POOL in random order, one every
    --burst-gap seconds, each first playlist read) every --burst-every minutes. One channel page, reloaded when it
    stops playing; the page's breaks are written with each probe."""
    out = Out(args, 'burst')
    page, profile_dir = await open_page(args)
    logged_in = args.profile != 'temp'
    started = time.time()
    end = started + args.minutes * 60

    def phase(now):
        minute = (now - started) / 60
        return 'light-before' if minute < args.light_before else 'heavy' if minute < args.light_before + args.heavy else 'light-after'

    channels = [c.strip('/') for c in args.channel] or live_channels(60)[args.slot::args.slots]
    n, channel, last_burst, probes = 0, None, 0.0, 0

    async def asked(items, kind):
        rows = await ask_many(page, channel, items)
        await asyncio.sleep(3)
        reads = {r['key']: r for r in (await page.read_async(READ.replace('KEYS', json.dumps([i[0] for i in items]))) or [])}
        state = await page.read(PAGE.replace('ROUND_MS', str(ROUND_S * 1000))) or {}
        for (key, c, _, _), row in zip(items, rows):
            read = {k: v for k, v in (reads.get(key) or {}).items() if k != 'text'}
            out.write({'type': kind, 'channel': channel, 'phase': phase(time.time()), 'label': label(c), 'tokenStatus': row.get('tokenStatus'),
                       'masterStatus': row.get('masterStatus'), 'errors': row.get('errors'), 'read': read,
                       'pageAds': state.get('pageAds'), 'pageRolls': state.get('pageRolls')})
    try:
        while time.time() < end:
            now = time.time()
            playing = channel and (await page.read(PAGE.replace('ROUND_MS', '15000')) or {}).get('pageSeen')
            if not playing:
                for _ in range(len(channels)):
                    candidate = channels[n % len(channels)]
                    n += 1
                    if await load_channel(page, candidate, logged_in):
                        channel = candidate
                        out.write({'type': 'channel', 'channel': channel, 'phase': phase(now)})
                        break
            probes += 1
            await asked([(f'probe{probes} {label(c)}', c, None, False) for c in PROBES], 'probe')
            if phase(now) == 'heavy' and now - last_burst >= args.burst_every * 60:
                last_burst = now
                order = [random.choice(BURST_POOL) for _ in range(args.burst_size)]
                out.write({'type': 'burstStart', 'channel': channel, 'size': len(order)})
                for i in range(0, len(order), 5):
                    await asked([(f'burst{probes}-{i + j} {label(c)}', c, None, False) for j, c in enumerate(order[i:i + 5])], 'burst')
                    await asyncio.sleep(args.burst_gap * 5)
                out.write({'type': 'burstEnd', 'channel': channel})
            await asyncio.sleep(max(1, args.probe_every - (time.time() - now)))
    finally:
        await page.close()
        out.close()
        if profile_dir:
            shutil.rmtree(profile_dir, ignore_errors=True)


TARGET, TRIGGER = combo('autoplay', 'android'), combo('embed', 'web')
ORDER_SOLO = [combo('autoplay', 'web'), combo('autoplay', 'android', 'signedOut'), combo('autoplay', 'android', 'bare', 'android'),
              combo('site', 'android'), combo('embed', 'android'), combo('picture-by-picture', 'android'), combo('picture-by-picture', 'web'),
              combo('frontpage', 'android'), combo('popout', 'android'), combo('channel_home_live', 'android'), combo('mobile_web', 'android'),
              combo('dashboard', 'android'), combo('autoplay', 'ios'), combo('autoplay', 'firetv'), combo('frontpage', 'web'), combo('site', 'web')]
FOLLOW = [3, 8, 13, 18, 23, 28, 33, 38]


def order_steps(cycle):
    """one cycle of plans: (step name, [(at seconds, 'ask' | 'read', [(role, combination)])])"""
    def solo(c, name='solo'):
        return (name, [(0, 'ask', [('target', c)])] + [(at, 'read', [('target', c)]) for at in FOLLOW])

    def pair(d, trigger=TRIGGER, name=None, read_trigger=True):
        if d == 0:
            plan = [(0, 'ask', [('trigger', trigger), ('target', TARGET)]), (3, 'read', [('trigger', trigger), ('target', TARGET)])]
        else:
            plan = [(0, 'ask', [('trigger', trigger)]), (d, 'ask', [('target', TARGET)]), (d + 3, 'read', [('target', TARGET)])]
            if read_trigger:
                plan.append((3, 'read', [('trigger', trigger)]))
        plan += [(d + at, 'read', [('target', TARGET)]) for at in FOLLOW[1:4]]
        return (name or f'pair{d}', plan)

    rapid = []
    for i in range(12):
        rapid += [(3.5 * i, 'ask', [(f't{i}', TARGET)]), (3.5 * i + 3, 'read', [(f't{i}', TARGET)])]
    before = [(0, 'ask', [('target', TARGET)]), (3, 'read', [('target', TARGET)]), (5, 'ask', [('trigger', TRIGGER)]),
              (8, 'read', [('trigger', TRIGGER), ('target', TARGET)])] + [(at, 'read', [('target', TARGET)]) for at in (13, 18, 23, 28)]
    other = combo('embed', 'web', 'signedOut') if cycle % 2 == 0 else combo('embed', 'web', 'bare')
    return [solo(TARGET), pair(0), solo(TARGET), pair(5), pair(10), pair(20), pair(40), pair(5, name='unread5', read_trigger=False),
            pair(5, trigger=other, name='other5'), ('before5', before), ('rapid', rapid),
            solo(ORDER_SOLO[(2 * cycle) % len(ORDER_SOLO)], 'soloType'), solo(ORDER_SOLO[(2 * cycle + 1) % len(ORDER_SOLO)], 'soloType')]


async def order(args):
    """One page on a channel whose new sessions start with their own preroll (the TRIGGER asked alone lists one). Steps
    at least --quiet seconds after the last token and never while the page lists ads: TARGET alone (solo), TRIGGER and
    TARGET at once (pair0), TARGET d seconds after TRIGGER (pair<d>; unread5 with the trigger's playlist never read,
    other5 with the trigger on another device id), TARGET 5 s before TRIGGER (before5), twelve TARGETs 3.5 s apart
    (rapid) and other combinations alone (soloType). Every playlist read is written."""
    out = Out(args, 'order')
    page, profile_dir = await open_page(args)
    logged_in = args.profile != 'temp'
    end = time.time() + args.minutes * 60
    channels = [c.strip('/') for c in args.channel]
    for _ in range(6):
        channels = channels or live_channels(160)[args.slot::args.slots]
        if channels:
            break
        await asyncio.sleep(10)
    n, channel, last_ask, uid, cycle, offline = 0, None, 0.0, 0, 0, False

    async def page_state():
        return await page.read(PAGE.replace('ROUND_MS', '10000')) or {}

    async def quiet():
        """wait for --quiet seconds since the last token and for 20 s of the page playing with no ad listed; False when
        the page stopped"""
        clear_since, silent = None, 0
        while time.time() < end:
            state = await page_state()
            if state.get('pageAds') or not state.get('pageSeen'):
                clear_since = None
            elif clear_since is None:
                clear_since = time.time()
            silent = 0 if state.get('pageSeen') else silent + 1
            if silent >= 10:
                return False
            if time.time() - last_ask >= args.quiet and clear_since and time.time() - clear_since >= 20:
                return True
            await asyncio.sleep(2)
        return False

    async def run(step, plan):
        nonlocal last_ask, uid, offline
        t0, sessions, ads = time.time(), {}, {}
        for at, what, items in sorted(plan, key=lambda entry: entry[0]):
            await asyncio.sleep(max(0, t0 + at - time.time()))
            if what == 'ask':
                keyed = []
                for role, c in items:
                    uid += 1
                    keyed.append((role, c, f'{step}#{uid} {label(c)}'))
                last_ask = time.time()
                rows = await ask_many(page, channel, [(key, c, None, False) for _, c, key in keyed])
                for (role, c, key), row in zip(keyed, rows):
                    sessions[role] = (key, c, last_ask)
                    offline = offline or row.get('masterStatus') == 404
                    out.write({'type': 'ask', 'channel': channel, 'cycle': cycle, 'step': step, 'role': role, 'label': label(c), 'key': key,
                               'atS': round(last_ask - t0, 1), 'tokenStatus': row.get('tokenStatus'), 'masterStatus': row.get('masterStatus'),
                               'errors': row.get('errors')})
            else:
                keyed = [(role, *sessions[role]) for role, _ in items if role in sessions]
                read_at = time.time()
                rows = {r.get('key'): r for r in (await page.read_async(READ.replace('KEYS', json.dumps([k for _, k, _, _ in keyed]))) or [])}
                state = await page_state()
                for role, key, c, asked in keyed:
                    read = {k: v for k, v in (rows.get(key) or {}).items() if k not in ('text', 'key')}
                    ads.setdefault(role, bool(read.get('ad') or read.get('stitched')) if read.get('status') == 200 else None)
                    out.write({'type': 'read', 'channel': channel, 'cycle': cycle, 'step': step, 'role': role, 'label': label(c), 'key': key,
                               'atS': round(read_at - t0, 1), 'sinceAskS': round(read_at - asked, 1), 'read': read,
                               'pageAds': state.get('pageAds'), 'pageRolls': state.get('pageRolls')})
        return ads

    try:
        while time.time() < end:
            # a channel whose TRIGGER, asked alone, starts with a preroll
            if channel is None or offline:
                channel, offline = None, False
                for _ in range(len(channels)):
                    candidate = channels[n % len(channels)]
                    n += 1
                    try:
                        loaded = await load_channel(page, candidate, logged_in)
                    except Exception as e:
                        out.write({'type': 'error', 'channel': candidate, 'error': str(e)[:200]})
                        await asyncio.sleep(5)
                        continue
                    if not loaded:
                        continue
                    channel = candidate
                    if not await quiet():
                        channel = None
                        continue
                    ads = await run('qualify', [(0, 'ask', [('trigger', TRIGGER)]), (3, 'read', [('trigger', TRIGGER)])])
                    out.write({'type': 'channel', 'channel': channel, 'triggerAds': ads.get('trigger')})
                    if ads.get('trigger'):
                        break
                    channel = None
                if channel is None:
                    break
            clean_triggers = 0
            for step, plan in order_steps(cycle):
                if time.time() >= end or offline:
                    break
                if not await quiet():
                    offline = True
                    break
                ads = await run(step, plan)
                if 'trigger' in ads and step != 'unread5':
                    clean_triggers += ads['trigger'] is False
            cycle += 1
            if clean_triggers >= 3:
                offline = True  # new sessions stopped starting with a preroll here: another channel
    finally:
        await page.close()
        out.close()
        if profile_dir:
            shutil.rmtree(profile_dir, ignore_errors=True)


PREBREAK_ARMS = {
    'solo': (0, [TARGET]),
    'soloSignedOut': (0, [combo('autoplay', 'android', 'signedOut')]),
    'soloBare': (0, [combo('autoplay', 'android', 'bare', 'android')]),
    'soloWeb': (0, [combo('autoplay', 'web')]),
    'soloLate': (20, [TARGET]),
    'soloAt35': (35, [TARGET]),
    'embedAt35': (35, [TRIGGER]),
    'four': (0, PROBES),
    'many': (0, [c for c in WATCH if c['set'] != 'anon']),
    'bareEmbed': (0, [combo('embed', 'web', 'bare'), combo('autoplay', 'android', 'bare', 'android'), combo('site', 'web', 'bare')]),
    'pyBare': (0, []),
}
PY_BARE = ['embed@web', 'autoplay@android', 'site@web']


async def prebreak(args):
    """A new temporary profile per channel load. When the page's first playlists list a preroll, one arm of
    PREBREAK_ARMS (in turn): its combinations asked at once (soloLate 20 s into the break, soloAt35 and embedAt35 35 s
    into it), every session read each 5 s until the page lists no ad for 15 s (150 s at most)."""
    out = Out(args, 'prebreak')
    end = time.time() + args.minutes * 60
    channels = [c.strip('/') for c in args.channel] or live_channels(160)[args.slot::args.slots]
    arms, seen, loads, taken, n = args.arms or list(PREBREAK_ARMS), collections.defaultdict(lambda: [0, 0]), 0, 0, 0
    while time.time() < end:
        known = [c for c, (total, ads) in seen.items() if total and ads / total >= 0.5 and c in channels]
        if known and random.random() < 0.7:
            channel = random.choice(known)
        else:
            channel = channels[n % len(channels)]
            n += 1
        loads += 1
        if loads % 40 == 0 and not args.channel:
            channels = live_channels(160)[args.slot::args.slots] or channels
        page, profile_dir = None, None
        try:
            page, profile_dir = await open_page(args)
            started = time.time()
            if not await load_channel(page, channel, False):
                out.write({'type': 'load', 'channel': channel, 'played': False})
                continue
            first, state = None, {}
            while time.time() - started < 50:
                state = await page.read(PAGE.replace('ROUND_MS', '60000')) or {}
                if state.get('pageSeen') and first is None:
                    first = time.time()
                if state.get('pageAds') or (first and time.time() - first >= 12):
                    break
                await asyncio.sleep(0.5)
            preroll = bool(state.get('pageAds'))
            seen[channel][0] += 1
            seen[channel][1] += preroll
            arm = arms[taken % len(arms)] if preroll else None
            out.write({'type': 'load', 'channel': channel, 'played': first is not None, 'preroll': preroll, 'rolls': state.get('pageRolls'), 'arm': arm,
                       'firstPlaylistS': round(first - started, 1) if first else None})
            if not preroll:
                continue
            taken += 1
            delay, combos = PREBREAK_ARMS[arm]
            break_start, last_ads, asked, keys, py = time.time(), time.time(), None, [], {}
            while time.time() - break_start < 150:
                now = time.time()
                if asked is None and now - break_start >= delay and arm == 'pyBare':
                    asked = now
                    made = await asyncio.gather(*[asyncio.to_thread(cold_session, channel, name) for name in PY_BARE])
                    for name, (session, uri) in zip(PY_BARE, made):
                        key = f'pyBare {name}/bare'
                        if uri:
                            py[key] = uri
                        out.write({'type': 'ask', 'channel': channel, 'arm': arm, 'label': name + '/bare', 'key': key, 'atS': round(asked - break_start, 1),
                                   'tokenStatus': session.get('tokenStatus'), 'masterStatus': session.get('masterStatus'), 'errors': []})
                elif asked is None and now - break_start >= delay:
                    asked = now
                    items = [(f'{arm} {label(c)}', c, None, False) for c in combos]
                    for (key, c, _, _), row in zip(items, await ask_many(page, channel, items)):
                        keys.append(key)
                        out.write({'type': 'ask', 'channel': channel, 'arm': arm, 'label': label(c), 'key': key, 'atS': round(asked - break_start, 1),
                                   'tokenStatus': row.get('tokenStatus'), 'masterStatus': row.get('masterStatus'), 'errors': row.get('errors')})
                    await asyncio.sleep(1)
                read_at = time.time()
                rows = await page.read_async(READ.replace('KEYS', json.dumps(keys))) if keys else []
                if py:
                    reads = await asyncio.gather(*[asyncio.to_thread(cold_read, uri) for uri in py.values()])
                    rows = (rows or []) + [dict(r, key=k) for k, r in zip(py, reads)]
                state = await page.read(PAGE.replace('ROUND_MS', str(ROUND_S * 1000))) or {}
                if state.get('pageAds'):
                    last_ads = read_at
                out.write({'type': 'round', 'channel': channel, 'arm': arm, 'atS': round(read_at - break_start, 1),
                           'sinceAskS': round(read_at - asked, 1) if asked else None, 'pageAds': state.get('pageAds'),
                           'pageRolls': state.get('pageRolls'), 'pageSeen': state.get('pageSeen'),
                           'rows': [{k: v for k, v in r.items() if k != 'text'} for r in rows or []]})
                if read_at - last_ads >= 15 and asked is not None:
                    break
                await asyncio.sleep(max(0.5, ROUND_S - (time.time() - now)))
            out.write({'type': 'breakEnd', 'channel': channel, 'arm': arm, 'pageAdsS': round(last_ads - break_start, 1)})
        except Exception as e:
            out.write({'type': 'error', 'channel': channel, 'error': str(e)[:200]})
        finally:
            if page:
                try:
                    await page.close()
                except Exception:
                    pass
            if profile_dir:
                shutil.rmtree(profile_dir, ignore_errors=True)
    out.close()


async def prerolls(args):
    out = Out(args, 'prerolls')
    started = time.time()
    end = started + args.minutes * 60
    channels = [c.strip('/') for c in args.channel] or live_channels(30)[:20]
    n = 0
    while time.time() < end:
        cycle_start = time.time()
        channel = channels[n % len(channels)]
        n += 1
        page = None
        try:
            page = await FirefoxPage.launch(None)
            await page.navigate('https://www.twitch.tv/' + channel)
            first, ads, seen, rolls = None, False, 0, set()
            while time.time() - cycle_start < 45:
                await asyncio.sleep(2)
                state = await page.read(PAGE.replace('ROUND_MS', '60000')) or {}
                seen = state.get('pageSeen') or 0
                if seen and first is None:
                    first = time.time()
                if state.get('pageAds'):
                    ads = True
                    rolls.update(state.get('pageRolls') or [])
                if first and time.time() - first >= 20:
                    break
            out.write({'type': 'preroll', 'channel': channel, 'played': first is not None, 'ads': ads, 'rolls': sorted(rolls),
                       'firstPlaylistS': round(first - cycle_start, 1) if first else None})
        except Exception as e:
            out.write({'type': 'error', 'channel': channel, 'error': str(e)[:200]})
        finally:
            if page:
                try:
                    await page.close()
                except Exception:
                    pass
        await asyncio.sleep(max(1, args.every - (time.time() - cycle_start)))
        if n % 20 == 0 and not args.channel:
            channels = live_channels(30)[:20] or channels


def clean(row):
    return row.get('status') == 200 and not row.get('ad') and not row.get('stitched') and (row.get('live') or 0) > 0 and (row.get('ageS') or 99) < 30


def summary(paths):
    per = collections.defaultdict(lambda: collections.Counter())
    pre = collections.defaultdict(lambda: collections.Counter())
    for path in paths:
        for line in (gzip.open(path, 'rt') if path.endswith('.gz') else open(path, encoding='utf-8')):
            r = json.loads(line)
            if r.get('type') == 'round' and r.get('inBreak') and r.get('pageAds'):
                for row in r.get('rows') or []:
                    if row.get('status') != 200:
                        continue
                    k = (r.get('phase'), row.get('kind'), row.get('label'))
                    per[k]['reads'] += 1
                    per[k]['clean'] += clean(row)
            elif r.get('type') == 'preroll' and r.get('played'):
                b = datetime.datetime.fromtimestamp(r['wall']).strftime('%H:') + ('00' if datetime.datetime.fromtimestamp(r['wall']).minute < 30 else '30')
                pre[b]['loads'] += 1
                pre[b]['ads'] += r.get('ads', False)
    for k in sorted(per, key=lambda k: (str(k[0]), str(k[1]), str(k[2]))):
        c = per[k]
        print(f'{k[0]:12} {k[1]:8} {k[2]:60} clean {c["clean"]:4} of {c["reads"]:4} reads while the page lists ads')
    for b in sorted(pre):
        print(f'prerolls {b}: {pre[b]["ads"]} of {pre[b]["loads"]} loads')


# the page's own PlaybackAccessToken request rewritten before it leaves (pagetoken mode); MODE is replaced
REWRITE = r"""() => {
  const mode = MODE;
  if (mode === "control") return;
  // type: the playerType asked; device: no Device-ID/X-Device-Id; other: no Client-Integrity/Client-Session-Id;
  // omit: no cookies (credentials omitted)
  const V = { embed: ["embed", 0, 0, 0], strip: [null, 1, 1, 1], embedStrip: ["embed", 1, 1, 1], popout: ["popout", 0, 0, 0],
              popoutStrip: ["popout", 1, 1, 1], embedNoDevice: ["embed", 1, 0, 0], embedOmit: ["embed", 0, 0, 1],
              embedNoOther: ["embed", 0, 1, 0],
              siteNoDevice: [null, 1, 0, 0], frontpageNoDevice: ["frontpage", 1, 0, 0], mobileNoDevice: ["mobile_web", 1, 0, 0],
              homeNoDevice: ["channel_home_live", 1, 0, 0], dashNoDevice: ["dashboard", 1, 0, 0] }[mode];
  const type = V[0];
  const drop = [...(V[1] ? ["device-id", "x-device-id"] : []), ...(V[2] ? ["client-integrity", "client-session-id"] : [])];
  const strip = drop.length > 0 || V[3];
  const native = window.fetch;
  window.__rewritten = 0;
  window.fetch = function (input, init) {
    try {
      const url = String((input && input.url) || input);
      const body = init && init.body;
      if (url.startsWith("https://gql.twitch.tv/") && typeof body === "string" && body.includes("PlaybackAccessToken")) {
        let parsed = JSON.parse(body);
        const ops = Array.isArray(parsed) ? parsed : [parsed];
        let touched = false;
        for (const op of ops) {
          if (!op || !String(op.operationName || "").startsWith("PlaybackAccessToken") || !op.variables || !op.variables.isLive) continue;
          if (type) op.variables.playerType = type;
          touched = true;
        }
        if (touched) {
          const next = Object.assign({}, init, { body: JSON.stringify(parsed) });
          if (strip) {
            const h = new Headers(init.headers || {});
            for (const name of drop) h.delete(name);
            next.headers = h;
            if (V[3]) next.credentials = "omit";
          }
          window.__rewritten++;
          return native.call(this, input, next);
        }
      }
    } catch (e) {}
    return native.apply(this, arguments);
  };
}"""
PAGETOKEN_VARIANTS = ['control', 'embed', 'strip', 'embedStrip']
PAGETOKEN_SETS = {'r6': ['control', 'popout', 'popoutStrip', 'embedStrip', 'embedNoDevice', 'embedOmit'], 'r7': ['control', 'popout', 'embedNoDevice'], 'ctl': ['control'], 'end': ['embedNoDevice'],
                  'r12': ['control', 'embedNoDevice', 'siteNoDevice', 'frontpageNoDevice', 'mobileNoDevice', 'homeNoDevice', 'dashNoDevice'],
                  'r13': ['control', 'embedNoDevice', 'frontpageNoDevice'], 'ctlEnd': ['control', 'embedNoDevice']}


async def pagetoken(args):
    """A new temporary profile per load; the page's own token request rewritten by variant, in turn per channel. Per
    load: whether it played, whether the first playlists listed ads (a preroll), the token rewrites, and the page's ad
    segments over --watch seconds."""
    out = Out(args, 'pagetoken')
    end = time.time() + args.minutes * 60
    channels = [c.strip('/') for c in args.channel]
    turn = collections.Counter()
    n = 0
    while time.time() < end:
        channel = channels[n % len(channels)]
        n += 1
        variants = PAGETOKEN_SETS.get(args.variants, PAGETOKEN_VARIANTS)
        variant = variants[(turn[channel] + channels.index(channel)) % len(variants)]
        turn[channel] += 1
        page, profile_dir = None, None
        try:
            page, profile_dir = await open_page(args, [REWRITE.replace('MODE', json.dumps(variant))])
            started = time.time()
            await page.navigate('https://www.twitch.tv/' + channel)
            first, state, rounds = None, {}, []
            while time.time() - started < 45:
                state = await page.read(PAGE.replace('ROUND_MS', '60000')) or {}
                if state.get('pageSeen') and first is None:
                    first = time.time()
                if state.get('pageAds') or (first and time.time() - first >= 12):
                    break
                await asyncio.sleep(0.5)
            preroll = bool(state.get('pageAds'))
            rewritten = await page.read('window.__rewritten || 0')
            watch_end = time.time() + args.watch
            while first and time.time() < watch_end:
                await asyncio.sleep(5)
                st = await page.read(PAGE.replace('ROUND_MS', '5000')) or {}
                video = await page.read("(() => { const v = document.querySelector('video'); return v ? [Math.round(v.currentTime), v.paused, v.videoHeight] : null; })()")
                rounds.append([round(time.time() - first), bool(st.get('pageAds')), st.get('pageRolls'), st.get('pageSeen'), video])
            out.write({'type': 'load', 'channel': channel, 'variant': variant, 'played': first is not None, 'preroll': preroll,
                       'rolls': state.get('pageRolls'), 'adSegments': state.get('pageAdSegments'), 'rewritten': rewritten,
                       'firstPlaylistS': round(first - started, 1) if first else None, 'rounds': rounds})
            print(channel, variant, 'played', first is not None, 'preroll', preroll, state.get('pageRolls'), 'rewritten', rewritten,
                  'later ads', sum(1 for r in rounds if r[1]), 'video', rounds[-1][4] if rounds else None, flush=True)
        except Exception as e:
            out.write({'type': 'error', 'channel': channel, 'variant': variant, 'error': str(e)[:200]})
        finally:
            if page:
                try:
                    await page.close()
                except Exception:
                    pass
            if profile_dir:
                shutil.rmtree(profile_dir, ignore_errors=True)
    out.close()


ANDROID_CID = 'kd1unb4b3q4t58fwlpcbzcbnm76a8fp'
COLD_ORDERS = [['autoplay@android', 'embed@web', 'site@web', 'autoplay@android'],
               ['embed@web', 'autoplay@android', 'site@web', 'autoplay@android'],
               ['site@web', 'embed@web', 'autoplay@android', 'autoplay@android']]


def cold_http(url, body=None, headers=None):
    request = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0', **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, response.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, ''
    except Exception:
        return 0, ''


def cold_session(channel, name):
    """a token and a master with the Client-ID alone; the 480p (or first) variant's URI"""
    type_, platform = name.split('@')
    cid = ANDROID_CID if platform == 'android' else WEB_CID
    body = {'operationName': 'PlaybackAccessToken', 'extensions': {'persistedQuery': {'version': 1, 'sha256Hash': 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'}},
            'variables': {'isLive': True, 'login': channel, 'isVod': False, 'vodID': '', 'playerType': type_, 'platform': platform}}
    status, text = cold_http('https://gql.twitch.tv/gql', body, {'Client-ID': cid, 'Content-Type': 'application/json'})
    access = (((json.loads(text) if text else {}).get('data') or {}).get('streamPlaybackAccessToken')) or {}
    if not access.get('value'):
        return {'tokenStatus': status}, None
    params = {'allow_source': 'true', 'allow_audio_only': 'true', 'fast_bread': 'true', 'p': str(random.randint(0, 9999999)),
              'platform': 'web', 'player_backend': 'mediaplayer', 'playlist_include_framerate': 'true',
              'reassignments_supported': 'true', 'supported_codecs': 'h264', 'transcode_mode': 'cbr_v1',
              'sig': access['signature'], 'token': access['value']}
    master_status, master = cold_http(f'https://usher.ttvnw.net/api/v2/channel/hls/{channel}.m3u8?' + urllib.parse.urlencode(params))
    lines = master.split('\n')
    variants = [(lines[i], lines[i + 1].strip()) for i in range(len(lines) - 1) if lines[i].startswith('#EXT-X-STREAM-INF') and 'RESOLUTION=' in lines[i]]
    pick = next((uri for inf, uri in variants if 'x480' in inf), variants[0][1] if variants else None)
    return {'tokenStatus': status, 'masterStatus': master_status, 'variants': len(variants)}, pick


def cold_read(uri):
    status, text = cold_http(uri)
    ad = live = 0
    title = None
    for line in text.split('\n'):
        if line.startswith('#EXTINF'):
            title = (line.split(',') + [''])[1].strip()
        elif line and not line.startswith('#'):
            if title in ('live', ''):
                live += 1
            else:
                ad += 1
            title = None
    return {'status': status, 'ad': ad, 'live': live, 'stitched': 'CLASS="twitch-stitched-ad"' in text,
            'rolls': sorted(set(re.findall(r'X-TV-TWITCH-AD-ROLL-TYPE="([^"]+)"', text)))}


async def cold(args):
    path = os.path.join(args.out, f'cold{args.tag}.jsonl')
    with open(path, 'a') as file:
        def write(record):
            record['wall'] = time.time()
            file.write(json.dumps(record) + '\n')
            file.flush()
        for index, channel in enumerate(args.channel):
            for position, name in enumerate(COLD_ORDERS[index % len(COLD_ORDERS)]):
                asked = time.time()
                session, uri = cold_session(channel, name)
                reads = []
                if uri:
                    for at in (0, 5, 10, 15, 20):
                        await asyncio.sleep(max(0, asked + at + 1 - time.time()))
                        reads.append(dict(cold_read(uri), atS=at))
                write({'type': 'cold', 'channel': channel, 'position': position, 'label': name + '/bare', **session, 'reads': reads})
                print(channel, position, name, session, [(r['ad'], r['live'], r['rolls']) for r in reads], flush=True)
                await asyncio.sleep(max(0, asked + args.quiet - time.time()))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['survey', 'watch', 'prerolls', 'burst', 'order', 'prebreak', 'cold', 'pagetoken', 'summary'])
    parser.add_argument('channel', nargs='*')
    parser.add_argument('--browser', choices=['firefox', 'brave'], default='firefox')
    parser.add_argument('--profile', choices=['login-copy', 'temp'], default='temp')
    parser.add_argument('--minutes', type=float, default=240)
    parser.add_argument('--light-before', type=float, default=45)
    parser.add_argument('--heavy', type=float, default=150)
    parser.add_argument('--idle', type=float, default=6)
    parser.add_argument('--every', type=float, default=150)
    parser.add_argument('--probe-every', type=float, default=60)
    parser.add_argument('--burst-every', type=float, default=20)
    parser.add_argument('--burst-size', type=int, default=150)
    parser.add_argument('--burst-gap', type=float, default=0.4)
    parser.add_argument('--quiet', type=float, default=60)
    parser.add_argument('--watch', type=float, default=60)
    parser.add_argument('--arms', nargs='*', default=[])
    parser.add_argument('--variants', default='')
    parser.add_argument('--slot', type=int, default=0)
    parser.add_argument('--slots', type=int, default=1)
    parser.add_argument('--survey', nargs='*', default=[])
    parser.add_argument('--tag', default='')
    parser.add_argument('--out', default=os.path.expanduser(f'~/purple-recordings/{datetime.date.today()}-free-streams'))
    args = parser.parse_args()
    if args.mode == 'summary':
        summary(args.channel)
        return
    if args.browser == 'brave' and args.profile == 'login-copy':
        parser.error('the login profile is a Firefox profile')
    os.makedirs(args.out, exist_ok=True)
    asyncio.run({'survey': survey, 'watch': watch, 'prerolls': prerolls, 'burst': burst, 'order': order, 'prebreak': prebreak, 'cold': cold, 'pagetoken': pagetoken}[args.mode](args))


if __name__ == '__main__':
    main()
