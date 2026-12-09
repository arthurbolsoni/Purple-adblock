# Probe, 2026-12-09 (T-865). How long a backup session's media playlist URL keeps answering, read from the channel's
# page as Purple's worker would read a session kept across a reload. Firefox through e2e/firefox.py (PURPLE_FIREFOX),
# record mode (no Purple).
#
# At the page's first load, for each combination (COMBOS), a token, a master and the 480p media playlist URL, several
# times over:
#   steady     one session per combination read every STEADY_S to the end (a session in use)
#   idle <g>   one session per combination and gap, read at its start and then again after g minutes with no read in
#              between, then once more STEADY_S later (a session kept unread, as across a reload after g minutes)
# Each read: HTTP status, ad and live segments, MEDIA-SEQUENCE, the age of the newest PROGRAM-DATE-TIME (a playlist
# that stops moving), ENDLIST. Each round also reads the page's own playlist state (its workers' fetches), as
# reload_tokens_probe.py does.
#
# Run: PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox ~/.venvs/purple-e2e/bin/python -u \
#        docs/findings/probes/session_lifetime_probe.py run [--profile login-copy|temp] [--minutes 95] [--gaps 0.5 1 2 5 10 20 40 60 90] /channel
#      ~/.venvs/purple-e2e/bin/python docs/findings/probes/session_lifetime_probe.py summary <lifetime-*.jsonl> ...
# With no channel, the first channel of the directory. Output: lifetime-<profile>.jsonl under --out, one line per read
# round. No token, signature, URL, device or session id is written.
import argparse, asyncio, collections, datetime, json, os, shutil, sys, tempfile, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'e2e'))
import reload_tokens_probe as base  # noqa: E402

STEADY_S, ROUND_S = 20, 5
COMBOS = [['site', 'web', 'page'], ['picture-by-picture', 'web', 'page'], ['autoplay', 'android', 'page'], ['embed', 'web', 'page']]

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

READ = r"""(async () => {
  const now = Date.now();
  const since = now - ROUND_MS;
  const seen = (window.__probePage || []).filter((o) => o.at >= since);
  const rows = await Promise.all(KEYS.map(async (key) => {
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
      const sequence = Number((text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] ?? -1);
      return { key, status: response.status, ad, live, stitched: /CLASS="twitch-stitched-ad"/.test(text), sequence,
               ageS: newest ? Math.round((now - newest) / 100) / 10 : null, ended: text.includes("#EXT-X-ENDLIST"), bytes: text.length };
    } catch (e) { return { key, status: 0, error: String(e).slice(0, 80) }; }
  }));
  return { pageAds: seen.some((o) => o.ad > 0), pageSeen: seen.length, path: location.pathname, rows };
})()"""


def plan(gaps):
    """the sessions: (key, combo, kind, gap minutes)"""
    out = []
    for combo in COMBOS:
        label = f'{combo[0]}@{combo[1]}/{combo[2]}'
        out.append((f'steady {label}', combo, 'steady', None))
        for g in gaps:
            out.append((f'idle {g:g} {label}', combo, 'idle', g))
    return out


async def run(args):
    import firefox
    import lib
    import twitch_selectors as sel
    lib.RECORDER = ''
    browser = await firefox.Firefox.launch(build=None, preloads=[base.CAPTURE, base.PAGE_CAPTURE], profile=args.profile_dir)
    path = os.path.join(args.out, f'lifetime-{args.profile}{args.tag}.jsonl')
    logged_in = args.profile != 'temp'
    try:
        channel = (args.channel or '').strip('/')
        if not channel:
            await browser.navigate('https://www.twitch.tv/directory/all')
            await asyncio.sleep(8)
            cards = await browser.read(f"[...document.querySelectorAll({json.dumps(sel.DIRECTORY_CARD)})].map((a) => a.getAttribute('href')).slice(0, 30)") or []
            channel = next(((c or '').strip('/') for c in cards if c and '/' not in c.strip('/') and c.strip('/') not in args.skip), '')
        await browser.navigate('https://www.twitch.tv/' + channel)
        if await base.wait_page(browser, logged_in) is None:
            print(json.dumps({'error': 'no page headers or video', 'channel': channel}), flush=True)
            return
        sessions = plan(args.gaps)
        started = {}
        for key, combo, kind, gap in sessions:
            js = SESSION.replace('CHANNEL', json.dumps(channel)).replace('COMBO', json.dumps(combo)).replace('KEY', json.dumps(key))
            result = await base.read_async(browser, js)
            started[key] = time.time()
            with open(path, 'a', encoding='utf-8') as f:
                f.write(json.dumps({'type': 'session', 'channel': channel, 'profile': args.profile, 'wall': started[key], 'kind': kind, 'gap': gap, **(result or {'key': key, 'error': 'failed'})}) + '\n')
        print(json.dumps({'channel': channel, 'profile': args.profile, 'sessions': len(sessions)}), flush=True)
        done = collections.Counter()
        last_steady = 0.0
        end = time.time() + args.minutes * 60
        while time.time() < end:
            now = time.time()
            due = []
            for key, combo, kind, gap in sessions:
                age = now - started[key]
                if kind == 'steady' and now - last_steady >= STEADY_S:
                    due.append(key)
                elif kind == 'idle':
                    # at its start, after its gap, and STEADY_S after that
                    marks = [0, gap * 60, gap * 60 + STEADY_S]
                    if done[key] < len(marks) and age >= marks[done[key]]:
                        due.append(key)
                        done[key] += 1
            if any(k.startswith('steady') for k in due):
                last_steady = now
            if due:
                result = await base.read_async(browser, READ.replace('KEYS', json.dumps(due)).replace('ROUND_MS', str(ROUND_S * 1000)))
                if result:
                    for row in result['rows']:
                        row['age'] = round(now - started[row['key']], 1)
                    with open(path, 'a', encoding='utf-8') as f:
                        f.write(json.dumps({'type': 'round', 'wall': now, **result}) + '\n')
            await asyncio.sleep(ROUND_S)
    finally:
        await browser.close()


def summary(paths):
    for path in paths:
        sessions, reads = {}, collections.defaultdict(list)
        page = []
        for line in open(path, encoding='utf-8'):
            r = json.loads(line)
            if r['type'] == 'session':
                sessions[r['key']] = r
            else:
                page.append((r['wall'], r.get('pageAds'), r.get('path')))
                for row in r['rows']:
                    reads[row['key']].append(row)
        if not sessions:
            continue
        first = min(s['wall'] for s in sessions.values())
        any_session = next(iter(sessions.values()))
        print(f"== {path}: {any_session['channel']} ({any_session['profile']}) {datetime.datetime.fromtimestamp(first).strftime('%Y-%m-%d %H:%M')}")
        ads = [w for w, a, _ in page if a]
        print(f"   page rounds {len(page)}, with ads {len(ads)}, paths {sorted({p for _, _, p in page})}")
        cell = lambda row: 'x' if row.get('status') != 200 else 'E' if row.get('ended') else 'S' if (row.get('ageS') or 0) > 60 else 'A' if row.get('ad') or row.get('stitched') else 'L'
        for key in sorted(sessions, key=lambda k: (k.split()[0] != 'steady', float(k.split()[1]) if k.startswith('idle') else 0, k)):
            rows = reads.get(key, [])
            s = sessions[key]
            if s.get('masterStatus') != 200:
                print(f"   {key:46} token {s.get('tokenStatus')} master {s.get('masterStatus')} {s.get('errors') or ''}")
                continue
            if key.startswith('steady'):
                marks = ''.join(cell(r) for r in rows)
                bad = next((r for r in rows if r.get('status') != 200), None)
                print(f"   {key:46} {len(rows)} reads, first failure {('at %.0f s status %s' % (bad['age'], bad['status'])) if bad else 'none'}; {collections.Counter(marks)}")
            else:
                print(f"   {key:46} " + '  '.join(f"{r['age']:>6.0f}s {r.get('status')} {cell(r)} seq {r.get('sequence')} age {r.get('ageS')}" for r in rows))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('part', choices=['run', 'summary'])
    parser.add_argument('channel', nargs='*')
    parser.add_argument('--profile', choices=['login-copy', 'temp'], default='temp')
    parser.add_argument('--minutes', type=float, default=95)
    parser.add_argument('--gaps', type=float, nargs='*', default=[0.5, 1, 2, 5, 10, 20, 40, 60, 90])
    parser.add_argument('--skip', nargs='*', default=[])
    parser.add_argument('--tag', default='')
    parser.add_argument('--out', default=os.path.expanduser(f'~/purple-recordings/{datetime.date.today()}-t865'))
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
