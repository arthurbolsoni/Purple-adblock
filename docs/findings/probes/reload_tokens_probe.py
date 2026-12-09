# Probe, 2026-12-08 (T-865). Backup tokens across a page reload (F5) at a preroll: new tokens at each load, new tokens
# on the same page without a reload, and the tokens of the first load kept through the reloads, read on their own
# playlists and asked for a new master. Firefox through e2e/firefox.py (PURPLE_FIREFOX), record mode (no Purple: the
# page's player gets Twitch's breaks as they are).
#
# Per channel, one cycle (WAVE_S apart, as a viewer's log of 2026-12-08 had its reloads 25 to 34 s apart):
#   L1  at the first load, as soon as the page's GQL headers are seen: one token per combination (COMBOS)
#   P   WAVE_S later, the same page: new tokens (a control without a reload)
#   R1  the page reloaded (a new navigation to the channel, as F5): new tokens
#   R2  reloaded again: new tokens
# At R1 and R2 the L1 tokens are also asked for a new master (usher, the same token and signature): rows `L1m@R1`,
# `L1m@R2`. Every playlist of the cycle is read each ROUND_S to the end of the cycle, the L1 ones across the reloads
# (rows `L1`, read after R1 and R2: the old session kept).
# A combination is a player type, a platform and a header set:
#   page       the page's own GQL headers (Authorization, Client-Integrity, device id, client version and session), as
#              Purple sends them (F-05)
#   anon       the same without Authorization (F-41's autoplay~anon); logged in only
#   signedOut  without Authorization, Client-Integrity and Client-Session-Id, with a random X-Device-Id of its own (the
#              reference script's opt-in signed-out backup tokens)
# Each round also reads the page's own media playlist (a Worker wrapper reads each one the page's workers fetch: ad and
# live segment counts, the roll of the ad DATERANGE) and the page's ad overlay.
#
# Run: PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox ~/.venvs/purple-e2e/bin/python -u \
#        docs/findings/probes/reload_tokens_probe.py run [--profile login-copy|temp] [--directory N] [--out DIR] /channel ...
#      ~/.venvs/purple-e2e/bin/python docs/findings/probes/reload_tokens_probe.py summary <reload-*.jsonl> ...
# Output: reload-<profile>.jsonl under DIR (default ~/purple-recordings/<date>-t863/), one line per cycle. No token,
# signature, device or session id is written.
import argparse, asyncio, collections, datetime, json, os, shutil, sys, tempfile, time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', '..', 'e2e'))

WAVE_S, ROUND_S = 25, 4
COMBOS = (
    # the chain of Purple 2.8.1, in its order
    [[t, p, 'page'] for t, p in [('site', 'android'), ('site', 'web'), ('popout', 'web'), ('frontpage', 'web'), ('mobile_web', 'web'),
                                 ('embed', 'web'), ('picture-by-picture', 'web'), ('picture-by-picture', 'android'), ('autoplay', 'android')]]
    # the types the main branch adds (F-42, F-43, the reference script's site on ios)
    + [[t, p, 'page'] for t, p in [('channel_home_live', 'web'), ('dashboard', 'web'), ('site', 'ios'), ('site', 'ps4')]]
    + [[t, p, 'anon'] for t, p in [('autoplay', 'android'), ('picture-by-picture', 'web')]]
    + [[t, p, 'signedOut'] for t, p in [('site', 'web'), ('picture-by-picture', 'web'), ('autoplay', 'android'), ('channel_home_live', 'web')]]
)

# the headers of the page's GQL requests, kept as they go
CAPTURE = r"""() => {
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

# each media playlist the page's workers fetch: its ad and live segments and roll, posted to the page
PAGE_CAPTURE = r"""() => {
  window.__probePage = [];
  const channel = new BroadcastChannel("probe-page");
  channel.onmessage = (event) => { window.__probePage.push(event.data); if (window.__probePage.length > 300) window.__probePage.shift(); };
  function hook() {
    const c = new BroadcastChannel("probe-page");
    const f = self.fetch;
    self.fetch = function (input, init) {
      const p = f.apply(this, arguments);
      try {
        const u = String((input && input.url) || input);
        if (u.includes(".m3u8") && !u.includes("usher.ttvnw.net")) {
          p.then((r) => r.clone().text()).then((t) => {
            let ad = 0, live = 0, title = null;
            for (const l of t.split("\n")) {
              if (l.startsWith("#EXTINF")) title = (l.split(",")[1] || "").trim();
              else if (l && !l.startsWith("#")) { if (title === "live") live++; else ad++; title = null; }
            }
            const roll = (t.match(/X-TV-TWITCH-AD-ROLL-TYPE="([^"]+)"/) || [])[1] || null;
            const pod = (t.match(/X-TV-TWITCH-AD-POD-FILLED-DURATION="([^"]+)"/) || [])[1] || null;
            c.postMessage({ at: Date.now(), ad, live, roll, pod, stitched: t.includes("twitch-stitched-ad") });
          }).catch(() => {});
        }
      } catch (e) {}
      return p;
    };
  }
  const prefix = "(" + hook.toString() + ")();\n";
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(url, options) {
      let script = null;
      try {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", String(url), false);
        xhr.send();
        if (xhr.status === 200) script = xhr.responseText;
      } catch (e) {}
      if (script == null) { super(url, options); return; }
      super(URL.createObjectURL(new Blob([prefix + script], { type: "text/javascript" })), options);
    }
  };
}"""

COMMON = r"""
  const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
  const HASH = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
  const page = window.__probeHeaders || {};
  const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const headersOf = (set) => {
    const base = Object.assign({}, page);
    if (set === "anon") delete base.authorization;
    if (set === "signedOut") {
      for (const name of ["authorization", "client-integrity", "client-session-id", "device-id"]) delete base[name];
      base["x-device-id"] = randomId();
    }
    return Object.assign(base, { "Client-ID": CLIENT_ID });
  };
  const flags = (value) => {
    try {
      const t = JSON.parse(value);
      const out = Object.fromEntries(Object.entries(t).filter(([k, v]) => typeof v === "boolean"));
      out.namesUser = t.user_id != null && t.user_id !== "";
      return out;
    } catch (e) { return null; }
  };
  const token = async (set, playerType, platform) => {
    const body = { operationName: "PlaybackAccessToken", variables: { isLive: true, login: CHANNEL, isVod: false, vodID: "", playerType, platform },
                   extensions: { persistedQuery: { version: 1, sha256Hash: HASH } } };
    try {
      const response = await fetch("https://gql.twitch.tv/gql", { method: "POST", headers: headersOf(set), body: JSON.stringify(body) });
      let answer = null;
      try { answer = await response.json(); } catch (e) {}
      const access = answer && answer.data && answer.data.streamPlaybackAccessToken;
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
      const lines = text.split("\n");
      const variants = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
          const name = (lines[i].match(/RESOLUTION=(\d+x\d+)/) || [])[1] || "?";
          const uri = (lines[i + 1] || "").trim();
          if (uri && !uri.startsWith("#")) variants.push({ name, uri });
        }
      }
      const pick = variants.find((v) => v.name.endsWith("x480")) || variants[0] || null;
      return { status: response.status, pick };
    } catch (e) { return { status: 0, pick: null }; }
  };
"""

# one wave of new tokens; each playlist goes to window.__probeBackups with its wave
WAVE = r"""(async () => {""" + COMMON + r"""
  window.__probeBackups = window.__probeBackups || [];
  const loggedIn = !!page.authorization;
  const rows = [];
  await Promise.all(COMBOS.filter(([t, p, set]) => set !== "anon" || loggedIn).map(async ([playerType, platform, set]) => {
    const label = playerType + "@" + platform + "/" + set;
    const started = Date.now();
    const t = await token(set, playerType, platform);
    const row = { label, tokenStatus: t.status, errors: t.errors, flags: t.flags };
    if (t.access) {
      const m = await master(t.access);
      row.masterStatus = m.status; row.variant = m.pick ? m.pick.name : null; row.ms = Date.now() - started;
      if (m.pick) window.__probeBackups.push({ wave: WAVE_NAME, label, uri: m.pick.uri, access: t.access });
    }
    rows.push(row);
  }));
  return { loggedIn, headers: Object.keys(page).sort(), rows };
})()"""

# the kept tokens of one wave asked for a new master
REMASTER = r"""(async () => {""" + COMMON + r"""
  const rows = [];
  const kept = (window.__probeBackups || []).filter((b) => b.wave === FROM && b.access);
  await Promise.all(kept.map(async (b) => {
    const m = await master(b.access);
    rows.push({ label: b.label, masterStatus: m.status, variant: m.pick ? m.pick.name : null });
    if (m.pick) window.__probeBackups.push({ wave: TO, label: b.label, uri: m.pick.uri, access: null });
  }));
  return { rows };
})()"""

ROUND = r"""(async () => {
  const ads = (text) => {
    let ad = 0, live = 0, title = null;
    for (const line of text.split("\n")) {
      if (line.startsWith("#EXTINF")) title = (line.split(",")[1] || "").trim();
      else if (line && !line.startsWith("#")) { if (title === "live") live++; else ad++; title = null; }
    }
    return { ad, live, stitched: /CLASS="twitch-stitched-ad"/.test(text) };
  };
  const since = Date.now() - ROUND_MS;
  const seen = (window.__probePage || []).filter((o) => o.at >= since);
  const pageNow = seen.length ? seen[seen.length - 1] : null;
  const overlay = !!document.querySelector(AD_OVERLAY);
  const rows = await Promise.all((window.__probeBackups || []).map(async (b) => {
    try {
      const response = await fetch(b.uri);
      const text = await response.text();
      return Object.assign({ wave: b.wave, label: b.label, status: response.status }, ads(text));
    } catch (e) { return { wave: b.wave, label: b.label, status: 0 }; }
  }));
  return { overlay, page: pageNow, pageAds: seen.some((o) => o.ad > 0), rows };
})()"""


async def read_async(browser, expression):
    """the value of a promise-returning expression (Firefox.read stringifies before awaiting)"""
    value = await browser.tab.evaluate(f'(async () => JSON.stringify(await ({expression})))()')
    return json.loads(value) if isinstance(value, str) else None


async def wait_page(browser, logged_in):
    """the page's GQL headers (with Authorization on a logged-in profile) and a <video>, 25 s at most"""
    started = time.time()
    while time.time() - started < 25:
        await asyncio.sleep(0.5)
        headers = await browser.read("Object.keys(window.__probeHeaders || {})") or []
        video = await browser.read("!!document.querySelector('video')")
        if headers and video and ('authorization' in headers or not logged_in):
            return time.time() - started
    return None


async def cycle(browser, name, args, sel):
    url = 'https://www.twitch.tv/' + name
    record = {'channel': name, 'profile': args.profile, 'wall': time.time(), 'waves': {}, 'remasters': {}, 'rounds': [], 'loads': []}
    logged_in = args.profile != 'temp'

    async def rounds_for(seconds):
        end = time.time() + seconds
        while time.time() < end:
            rnd = await read_async(browser, ROUND.replace('AD_OVERLAY', json.dumps(sel.AD_OVERLAY)).replace('ROUND_MS', str(ROUND_S * 1000)))
            if rnd:
                rnd['wall'] = time.time()
                record['rounds'].append(rnd)
            await asyncio.sleep(max(0.0, min(ROUND_S, end - time.time())))

    async def wave(wave_name):
        js = WAVE.replace('CHANNEL', json.dumps(name)).replace('COMBOS', json.dumps(COMBOS)).replace('WAVE_NAME', json.dumps(wave_name))
        result = await read_async(browser, js)
        record['waves'][wave_name] = {'wall': time.time(), **(result or {'error': 'wave failed'})}

    async def load(label):
        await browser.navigate(url)
        waited = await wait_page(browser, logged_in)
        record['loads'].append({'label': label, 'wall': time.time(), 'waited': waited})
        return waited

    if await load('L1') is None:
        record['error'] = 'no page headers or video'
        return record
    await wave('L1')
    await rounds_for(WAVE_S)
    await wave('P')
    await rounds_for(WAVE_S)
    for reload in ('R1', 'R2'):
        kept = await read_async(browser, "(async () => window.__probeBackups || [])()") or []
        if await load(reload) is None:
            record['error'] = f'no page headers or video at {reload}'
            break
        await read_async(browser, f"(async () => {{ window.__probeBackups = {json.dumps(kept)}; return 1; }})()")
        remaster = await read_async(browser, REMASTER.replace('CHANNEL', json.dumps(name)).replace('FROM', json.dumps('L1')).replace('TO', json.dumps(f'L1m@{reload}')))
        record['remasters'][f'L1m@{reload}'] = remaster
        await wave(reload)
        await rounds_for(WAVE_S)
    return record


async def run(args):
    import firefox
    import lib
    import twitch_selectors as sel
    lib.RECORDER = ''
    browser = await firefox.Firefox.launch(build=None, preloads=[CAPTURE, PAGE_CAPTURE], profile=args.profile_dir)
    path = os.path.join(args.out, f'reload-{args.profile}{args.tag}.jsonl')
    try:
        channels = [c.strip('/') for c in args.channels]
        if args.directory:
            await browser.navigate('https://www.twitch.tv/directory/all')
            await asyncio.sleep(8)
            cards = await browser.read(f"[...document.querySelectorAll({json.dumps(sel.DIRECTORY_CARD)})].map((a) => a.getAttribute('href')).slice(0, 60)") or []
            for card in cards:
                name = (card or '').strip('/')
                if name and '/' not in name and name not in channels and name not in args.skip:
                    channels.append(name)
                if len(channels) >= len(args.channels) + args.directory:
                    break
        for name in channels:
            record = await cycle(browser, name, args, sel)
            with open(path, 'a', encoding='utf-8') as f:
                f.write(json.dumps(record) + '\n')
            print(json.dumps({'channel': name, 'profile': args.profile, 'error': record.get('error')}), flush=True)
            for line in summarize(record):
                print('  ' + line, flush=True)
            await browser.navigate('about:blank')
            await asyncio.sleep(args.gap)
    finally:
        await browser.close()


def is_ad(row):
    return bool(row.get('ad') or row.get('stitched'))


def outcomes(record):
    """per (row wave, label): the reads in order as 'A' (ad segments or an ad DATERANGE), 'L' (live only), 'x' (failed);
    L1 reads are split by the load they were read under (L1, L1@R1, L1@R2)"""
    loads = sorted(record.get('loads', []), key=lambda l: l['wall'])
    out = collections.defaultdict(list)
    for rnd in record.get('rounds', []):
        under = [l['label'] for l in loads if l['wall'] <= rnd['wall']]
        current = under[-1] if under else 'L1'
        for row in rnd['rows']:
            wave = row['wave']
            if wave in ('L1', 'P') and current in ('R1', 'R2'):
                wave = f'{wave}@{current}'
            out[(wave, row['label'])].append('x' if row.get('status') != 200 else 'A' if is_ad(row) else 'L')
    return out


def page_state(record):
    """per load: whether the page's own playlist listed ad segments in a round, and the rolls seen"""
    loads = sorted(record.get('loads', []), key=lambda l: l['wall'])
    state = collections.OrderedDict((l['label'], {'ads': 0, 'rounds': 0, 'rolls': set(), 'overlay': 0}) for l in loads)
    for rnd in record.get('rounds', []):
        under = [l['label'] for l in loads if l['wall'] <= rnd['wall']]
        if not under:
            continue
        s = state[under[-1]]
        s['rounds'] += 1
        s['ads'] += 1 if rnd.get('pageAds') else 0
        s['overlay'] += 1 if rnd.get('overlay') else 0
        if rnd.get('page') and rnd['page'].get('roll'):
            s['rolls'].add(rnd['page']['roll'])
    return state


def summarize(record):
    lines = []
    for label, s in page_state(record).items():
        lines.append(f"page {label}: ads in {s['ads']}/{s['rounds']} rounds, overlay {s['overlay']}, rolls {','.join(sorted(s['rolls'])) or '-'}")
    table = outcomes(record)
    for wave in ('L1', 'P', 'L1@R1', 'P@R1', 'L1m@R1', 'R1', 'L1@R2', 'P@R2', 'L1m@R2', 'R2'):
        rows = {label: reads for (w, label), reads in table.items() if w == wave}
        if not rows:
            continue
        clean = sorted(label for label, reads in rows.items() if reads and reads[0] == 'L')
        lines.append(f"{wave:7} clean at first read {len(clean)}/{len(rows)}: {', '.join(clean) or '-'}")
    return lines


def by_page_state(paths):
    """per load (L1, P's moment, R1, R2), with the page's own playlist in a break (ad segments in 2 rounds or more of
    that load) or not: for each kind of source, the share of combinations clean at every read under that load and at
    their first read under it. Kinds: `new` (tokens asked at that load or, for P, on the same page), `kept` (the
    playlists of earlier waves read on, the old sessions), `remaster` (the L1 tokens asked for a new master at that
    load)"""
    totals = collections.defaultdict(lambda: [0, 0, 0])  # all reads clean, first read clean, combinations
    for path in paths:
        for line in open(path, encoding='utf-8'):
            record = json.loads(line)
            loads = sorted(record.get('loads', []), key=lambda l: l['wall'])
            if not loads:
                continue
            p_wall = (record.get('waves', {}).get('P') or {}).get('wall')
            per = collections.defaultdict(list)  # (moment, wave, label) -> reads
            for rnd in record.get('rounds', []):
                under = [l['label'] for l in loads if l['wall'] <= rnd['wall']]
                if not under:
                    continue
                moment = under[-1]
                if moment == 'L1' and p_wall and rnd['wall'] >= p_wall:
                    moment = 'P'
                for row in rnd['rows']:
                    if row.get('status') == 200:
                        per[(moment, row['wave'], row['label'])].append(not is_ad(row))
            page = collections.defaultdict(lambda: [0, 0])
            for rnd in record.get('rounds', []):
                under = [l['label'] for l in loads if l['wall'] <= rnd['wall']]
                if not under:
                    continue
                moment = under[-1]
                if moment == 'L1' and p_wall and rnd['wall'] >= p_wall:
                    moment = 'P'
                page[moment][0] += 1 if rnd.get('pageAds') else 0
                page[moment][1] += 1
            for (moment, wave, label), reads in per.items():
                if moment in ('L1', 'P'):
                    kind = 'new' if wave == moment else 'kept'
                else:
                    kind = 'new' if wave == moment else 'remaster' if wave == f'L1m@{moment}' else 'kept' if not wave.startswith('L1m@') else 'kept'
                in_break = page[moment][0] >= 2
                t = totals[(record['profile'], 'break' if in_break else 'no break', moment, kind)]
                t[0] += all(reads)
                t[1] += reads[0]
                t[2] += 1
    print('\nper load and page state: combinations clean at every read / clean at the first read / combinations')
    for key in sorted(totals):
        t = totals[key]
        print(f'{key[0]:10} {key[1]:9} {key[2]:3} {key[3]:9} all {t[0]:4}/{t[2]:<4} ({100 * t[0] / t[2]:3.0f}%)  first {t[1]:4}/{t[2]:<4} ({100 * t[1] / t[2]:3.0f}%)')


def summary(paths):
    """totals over cycles: per wave and combination, cycles clean at the first read and reads clean, with the page in
    a break (its playlist had ad segments in a round of that load) or not"""
    totals = collections.defaultdict(lambda: [0, 0, 0, 0])  # first-read clean, first reads, reads clean, reads
    cycles = 0
    for path in paths:
        for line in open(path, encoding='utf-8'):
            record = json.loads(line)
            if record.get('error') and not record.get('rounds'):
                continue
            cycles += 1
            print(f"== {record['channel']} ({record['profile']}) {datetime.datetime.fromtimestamp(record['wall']).strftime('%H:%M')}")
            for text in summarize(record):
                print('   ' + text)
            for (wave, label), reads in outcomes(record).items():
                t = totals[(record['profile'], wave, label)]
                good = [r for r in reads if r != 'x']
                if good:
                    t[0] += good[0] == 'L'
                    t[1] += 1
                t[2] += sum(r == 'L' for r in good)
                t[3] += len(good)
    print(f'\n{cycles} cycles; first read clean / cycles, reads clean / reads')
    for profile in sorted({k[0] for k in totals}):
        print(f'\n[{profile}]')
        labels = sorted({k[2] for k in totals if k[0] == profile}, key=lambda l: next((i for i, c in enumerate(COMBOS) if f'{c[0]}@{c[1]}/{c[2]}' == l), 99))
        waves = ('L1', 'P', 'L1@R1', 'L1m@R1', 'R1', 'L1@R2', 'L1m@R2', 'R2')
        print(f"{'combination':38}" + ''.join(f'{w:>14}' for w in waves))
        for label in labels:
            cells = []
            for w in waves:
                t = totals.get((profile, w, label))
                cells.append(f'{t[0]}/{t[1]} {t[2]}/{t[3]}' if t else '-')
            print(f'{label:38}' + ''.join(f'{c:>14}' for c in cells))
    by_page_state(paths)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('part', choices=['run', 'summary'])
    parser.add_argument('channels', nargs='*')
    parser.add_argument('--profile', choices=['login-copy', 'temp'], default='login-copy')
    parser.add_argument('--directory', type=int, default=0, help='also this many channels from the directory')
    parser.add_argument('--skip', nargs='*', default=[], help='channels not to take from the directory')
    parser.add_argument('--gap', type=float, default=20, help='seconds on about:blank between cycles')
    parser.add_argument('--tag', default='')
    parser.add_argument('--out', default=os.path.expanduser(f'~/purple-recordings/{datetime.date.today()}-t863'))
    args = parser.parse_args()
    if args.part == 'summary':
        summary(args.channels)
        return
    os.makedirs(args.out, exist_ok=True)
    import firefox
    args.profile_dir = None
    if args.profile == 'login-copy':
        # without the saved session (its restored tab discards the context the driver holds)
        args.profile_dir = tempfile.mkdtemp(prefix='purple-login-copy-')
        shutil.copytree(firefox.LOGIN_PROFILE, args.profile_dir, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('lock', '.parentlock', 'parent.lock', 'cache2', 'startupCache',
                                                      'sessionstore.jsonlz4', 'sessionstore-backups', 'sessionCheckpoints.json'))
    try:
        asyncio.run(run(args))
    finally:
        if args.profile == 'login-copy':
            shutil.rmtree(args.profile_dir, ignore_errors=True)


if __name__ == '__main__':
    main()
