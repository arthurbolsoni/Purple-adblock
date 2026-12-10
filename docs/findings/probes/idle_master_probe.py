# Probe, 2026-12-09 (T-867). Backup masters kept the way Purple keeps them (F-22's at the load, F-19's: asked outside a
# break, their media playlist read only in the page's breaks), against sessions read all along and new tokens asked at
# the break. Firefox through e2e/firefox.py (PURPLE_FIREFOX), record mode (no Purple: the page's player gets Twitch's
# breaks as they are).
#
# Per backup combination (COMBOS), on one channel page for --minutes:
#   steady     one session read every STEADY_S to the end (a session in use)
#   warm       one session read every WARM_S outside the page's breaks and every round in them (kept read now and then)
#   pool <n>   one session asked at minute n * --pool-every (outside a break; one asked inside waits for its end), its
#              media playlist read only while the page lists ads and AFTER_S past it (Purple's stored masters)
#   fresh <k>  one session asked at the first round of the page's k-th break, read like the pools from then on (a token
#              asked inside the break, F-09)
# Each read: HTTP status, ad and live segments, the roll types of the ad DATERANGEs (PREROLL, MIDROLL), MEDIA-SEQUENCE,
# the age of the newest PROGRAM-DATE-TIME, ENDLIST. Each round reads the page's own playlist state first (its workers'
# fetches over the last ROUND_S, with the roll type), as reload_tokens_probe.py does.
#
# Run: PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox ~/.venvs/purple-e2e/bin/python -u \
#        docs/findings/probes/idle_master_probe.py run [--profile login-copy|temp] [--minutes 90] [--pool-every 15] [--pick N] [/channel]
#      ~/.venvs/purple-e2e/bin/python docs/findings/probes/idle_master_probe.py summary <idle-*.jsonl> ...
# With no channel, the Nth live channel of the directory (--pick, from 0). Output: idle-<profile><tag>.jsonl under --out,
# one line per session and per round. No token, signature, URL, device or session id is written.
import argparse, asyncio, collections, datetime, json, os, shutil, sys, tempfile, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'e2e'))
import reload_tokens_probe as base  # noqa: E402

STEADY_S, WARM_S, ROUND_S, AFTER_S, BREAK_GAP_S = 20, 300, 5, 40, 15
# Purple's full-quality backups at a midroll, and its 360p one
COMBOS = [['embed', 'web', 'page'], ['popout', 'web', 'page'], ['site', 'android', 'page'], ['picture-by-picture', 'web', 'page']]

# one session for a combination: token, master, the 480p URL (kept in the page's window, never returned whole)
SESSION = r"""(async () => {""" + base.COMMON + r"""
  window.__probeSessions = window.__probeSessions || {};
  const [playerType, platform, set] = COMBO;
  const t = await token(set, playerType, platform);
  if (!t.access) return { key: KEY, tokenStatus: t.status, errors: t.errors };
  const m = await master(t.access);
  if (m.pick) window.__probeSessions[KEY] = m.pick.uri;
  return { key: KEY, tokenStatus: t.status, masterStatus: m.status, variant: m.pick ? m.pick.name : null };
})()"""

PAGE = r"""(() => {
  const since = Date.now() - ROUND_MS;
  const seen = (window.__probePage || []).filter((o) => o.at >= since);
  const rolls = [...new Set(seen.map((o) => o.roll).filter(Boolean))];
  return { pageAds: seen.some((o) => o.ad > 0), pageAdSegments: Math.max(0, ...seen.map((o) => o.ad)), pageRolls: rolls,
           pageSeen: seen.length, path: location.pathname };
})()"""

READ = r"""(async () => {
  const now = Date.now();
  return await Promise.all(KEYS.map(async (key) => {
    const uri = (window.__probeSessions || {})[key];
    if (!uri) return { key, status: -1 };
    try {
      const response = await fetch(uri);
      const text = await response.text();
      let ad = 0, live = 0, title = null, newest = null;
      for (const line of text.split("\n")) {
        if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) newest = Date.parse(line.slice(25));
        else if (line.startsWith("#EXTINF")) title = (line.split(",")[1] || "").trim();
        else if (line && !line.startsWith("#")) { if (title === "live") live++; else ad++; title = null; }
      }
      const rolls = [...new Set([...text.matchAll(/X-TV-TWITCH-AD-ROLL-TYPE="([^"]+)"/g)].map((m) => m[1]))];
      const sequence = Number((text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] ?? -1);
      return { key, status: response.status, ad, live, rolls, stitched: /CLASS="twitch-stitched-ad"/.test(text), sequence,
               ageS: newest ? Math.round((now - newest) / 100) / 10 : null, ended: text.includes("#EXT-X-ENDLIST") };
    } catch (e) { return { key, status: 0, error: String(e).slice(0, 80) }; }
  }));
})()"""


def label(combo):
    return f'{combo[0]}@{combo[1]}'


async def pick_channel(browser, sel, pick, skip):
    await browser.navigate('https://www.twitch.tv/directory/all')
    await asyncio.sleep(8)
    cards = await browser.read(f"[...document.querySelectorAll({json.dumps(sel.DIRECTORY_CARD)})].map((a) => a.getAttribute('href')).slice(0, 40)") or []
    names = []
    for c in cards:
        name = (c or '').strip('/')
        if name and '/' not in name and name not in skip and name not in names:
            names.append(name)
    return names[pick] if len(names) > pick else ''


async def run(args):
    import firefox
    import lib
    import twitch_selectors as sel
    lib.RECORDER = ''
    browser = await firefox.Firefox.launch(build=None, preloads=[base.CAPTURE, base.PAGE_CAPTURE], profile=args.profile_dir)
    path = os.path.join(args.out, f'idle-{args.profile}{args.tag}.jsonl')
    logged_in = args.profile != 'temp'

    def write(record):
        with open(path, 'a', encoding='utf-8') as f:
            f.write(json.dumps(record) + '\n')

    try:
        channel = (args.channel or '').strip('/') or await pick_channel(browser, sel, args.pick, args.skip)
        await browser.navigate('https://www.twitch.tv/' + channel)
        if await base.wait_page(browser, logged_in) is None:
            print(json.dumps({'error': 'no page headers or video', 'channel': channel}), flush=True)
            return
        print(json.dumps({'channel': channel, 'profile': args.profile, 'out': path}), flush=True)
        started = time.time()
        sessions = {}  # key -> {'kind', 'combo', 'created', 'last'}

        async def ask(key, combo, kind, now):
            js = SESSION.replace('CHANNEL', json.dumps(channel)).replace('COMBO', json.dumps(combo)).replace('KEY', json.dumps(key))
            result = await base.read_async(browser, js) or {'key': key, 'error': 'failed'}
            sessions[key] = {'kind': kind, 'combo': combo, 'created': now, 'last': None}
            write({'type': 'session', 'channel': channel, 'profile': args.profile, 'wall': now, 'kind': kind, **result})

        pools_made, breaks, in_break, last_ads, break_first = 0, 0, False, 0.0, 0.0
        for combo in COMBOS:
            await ask(f'steady {label(combo)}', combo, 'steady', time.time())
            await ask(f'warm {label(combo)}', combo, 'warm', time.time())
        end = started + args.minutes * 60
        while time.time() < end:
            now = time.time()
            page = await base.read_async(browser, PAGE.replace('ROUND_MS', str(ROUND_S * 1000))) or {}
            if page.get('pageAds'):
                last_ads = now
            was = in_break
            in_break = now - last_ads < BREAK_GAP_S if last_ads else False
            if in_break and not was:
                breaks += 1
                break_first = now
                for combo in COMBOS:
                    await ask(f'fresh {breaks} {label(combo)}', combo, 'fresh', time.time())
            # a pool is asked outside a break, as F-22 at a load
            while not in_break and pools_made * args.pool_every * 60 <= now - started:
                for combo in COMBOS:
                    await ask(f'pool {pools_made} {label(combo)}', combo, 'pool', time.time())
                pools_made += 1
            near = in_break or (last_ads and now - last_ads < AFTER_S)
            due = []
            for key, s in sessions.items():
                since = now - (s['last'] or 0)
                if s['kind'] == 'steady' and since >= STEADY_S:
                    due.append(key)
                elif s['kind'] == 'warm' and (near or since >= WARM_S):
                    due.append(key)
                elif s['kind'] in ('pool', 'fresh') and near and (s['kind'] == 'fresh' or s['created'] < break_first):
                    # a pool asked after the break began waits for the next one
                    due.append(key)
            read_at = time.time()
            rows = await base.read_async(browser, READ.replace('KEYS', json.dumps(due))) if due else []
            for row in rows or []:
                s = sessions[row['key']]
                row['unreadS'] = round(read_at - (s['last'] or s['created']), 1)
                row['fromCreatedS'] = round(read_at - s['created'], 1)
                row['firstRead'] = s['last'] is None
                s['last'] = read_at
            write({'type': 'round', 'wall': read_at, 'inBreak': in_break, 'break': breaks if in_break else None, **page, 'rows': rows or []})
            await asyncio.sleep(max(0.5, ROUND_S - (time.time() - now)))
    finally:
        await browser.close()


def load(path):
    sessions, rounds = {}, []
    for line in open(path, encoding='utf-8'):
        r = json.loads(line)
        if r['type'] == 'session':
            sessions[r['key']] = r
        else:
            rounds.append(r)
    return sessions, rounds


def page_breaks(rounds):
    """the page's breaks: runs of rounds whose page playlist listed ad segments, BREAK_GAP_S apart at most"""
    out = []
    for r in rounds:
        if not r.get('pageAds'):
            continue
        if out and r['wall'] - out[-1]['last'] <= BREAK_GAP_S:
            out[-1]['last'] = r['wall']
            out[-1]['rolls'].update(r.get('pageRolls') or [])
            out[-1]['peak'] = max(out[-1]['peak'], r.get('pageAdSegments') or 0)
        else:
            out.append({'first': r['wall'], 'last': r['wall'], 'rolls': set(r.get('pageRolls') or []), 'peak': r.get('pageAdSegments') or 0})
    return out


def clean(row):
    return row.get('status') == 200 and not row.get('ad') and not row.get('stitched') and (row.get('ageS') or 0) < 60


def summary(paths):
    for path in paths:
        sessions, rounds = load(path)
        if not sessions or not rounds:
            continue
        start = min(s['wall'] for s in sessions.values())
        one = next(iter(sessions.values()))
        print(f"== {path}: {one['channel']} ({one['profile']}) {datetime.datetime.fromtimestamp(start).strftime('%Y-%m-%d %H:%M')}, "
              f"{(rounds[-1]['wall'] - start) / 60:.0f} min")
        failed = [k for k, s in sessions.items() if s.get('masterStatus') != 200]
        if failed:
            print(f"   no master: {failed}")
        for i, b in enumerate(page_breaks(rounds), 1):
            length = b['last'] - b['first'] + ROUND_S
            print(f"   break {i} at {(b['first'] - start) / 60:5.1f} min, page ads for {length:.0f} s, rolls {sorted(b['rolls'])}, up to {b['peak']} ad segments")
            reads = collections.defaultdict(list)
            for r in rounds:
                if b['first'] - ROUND_S <= r['wall'] <= b['last'] + AFTER_S:
                    for row in r['rows']:
                        reads[row['key']].append((r['wall'], row))
            for key in sorted(reads, key=lambda k: (['steady', 'warm', 'pool', 'fresh'].index(k.split()[0]), k)):
                rows = reads[key]
                firstw, first = rows[0]
                state = 'x' if first.get('status') != 200 else 'L' if clean(first) else 'A'
                cleanat = next((w for w, row in rows if clean(row)), None)
                when = f"clean at {cleanat - b['first']:+5.0f} s" if cleanat else 'no clean read'
                print(f"     {key:38} unread {first['unreadS'] / 60:5.1f} min{' (first read)' if first.get('firstRead') else '             '}"
                      f"  first {state} {','.join(first.get('rolls') or []) or '-':16} {when}  (page ads end {b['last'] - b['first']:+.0f} s)")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('part', choices=['run', 'summary'])
    parser.add_argument('channel', nargs='*')
    parser.add_argument('--profile', choices=['login-copy', 'temp'], default='temp')
    parser.add_argument('--minutes', type=float, default=90)
    parser.add_argument('--pool-every', type=float, default=15)
    parser.add_argument('--pick', type=int, default=0)
    parser.add_argument('--skip', nargs='*', default=[])
    parser.add_argument('--tag', default='')
    parser.add_argument('--out', default=os.path.expanduser(f'~/purple-recordings/{datetime.date.today()}-t867'))
    args = parser.parse_args()
    if args.part == 'summary':
        summary(args.channel)
        return
    args.channel = args.channel[0] if args.channel else None
    os.makedirs(args.out, exist_ok=True)
    import firefox
    args.profile_dir = None
    if args.profile == 'login-copy':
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
