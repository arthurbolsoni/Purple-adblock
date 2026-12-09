# Probe, 2026-12-09 (T-865, F-60). Purple through page reloads (F5) 25 s apart, as a viewer's log of 2026-12-08 had
# them: at each load, whether the page's playlist was in a break, what served it (a backup, F-60's kept sessions) and
# how many ad segments went out blank. Firefox through e2e/firefox.py (PURPLE_FIREFOX) with the extension build
# (dist/purple-adblock-firefox), `debug` on (window.__purple.events), keepBackupSessions on or off.
#
# Per channel: L1 (the first load), then R1 to R<n> (--reloads, default 5: the page loaded again, the same tab and
# browser: the extension's storage and the tab's sessionStorage stay), WAIT_S apart; window.__purple.events is read just
# before each reload.
#
# Run: PURPLE_FIREFOX=~/firefox/161.0/firefox/firefox ~/.venvs/purple-e2e/bin/python -u \
#        docs/findings/probes/reload_kept_probe.py run --keep on|off [--directory 8] [--skip /a /b] [/channel ...]
#      ~/.venvs/purple-e2e/bin/python docs/findings/probes/reload_kept_probe.py summary <reload-kept-*.jsonl> ...
# Output: reload-kept-<on|off><tag>.jsonl under --out, one line per load. No token, URL, device or session id is written.
import argparse, asyncio, collections, datetime, json, os, sys, time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'e2e'))

WAIT_S = 25
KEEP = ('type', 'playerType', 'count', 'outcome', 'kept', 'status', 'at')


async def events(browser):
    value = await browser.read("JSON.stringify((window.__purple && window.__purple.events) || [])")
    try:
        return json.loads(value) if isinstance(value, str) else []
    except ValueError:
        return []


def summarize_load(evs):
    """what one load's events say: the page's break, the backups served, blank segments, F-60's reads"""
    types = collections.Counter(e.get('type') for e in evs)
    ads = [e for e in evs if e.get('type') == 'adDetected']
    used = [e for e in evs if e.get('type') == 'backupUsed']
    blank = [e for e in evs if e.get('type') == 'blankInserted']
    first_ad = ads[0].get('at') if ads else None
    first_used = used[0].get('at') if used else None
    first_blank = blank[0].get('at') if blank else None
    return {
        'inBreak': bool(ads),
        'adPolls': len(ads),
        'served': sorted({e.get('playerType') for e in used if e.get('playerType')}),
        'servedFirst': bool(used) and (first_blank is None or (first_used is not None and first_used <= first_blank)),
        'blankListed': sum(e.get('count') or 0 for e in blank),
        'kept': sum(e.get('count') or 0 for e in evs if e.get('type') == 'keptSessions'),
        'keptReads': collections.Counter(f"{e.get('playerType')}:{e.get('kept')}" for e in evs if e.get('type') == 'keptSessionRead'),
        'tried': collections.Counter(f"{e.get('playerType')}:{e.get('outcome')}" for e in evs if e.get('type') == 'backupTried'),
        'firstAdToServedMs': (first_used - first_ad) if first_ad is not None and first_used is not None else None,
        'types': types,
    }


async def run(args):
    import firefox
    import lib
    import twitch_selectors as sel
    lib.RECORDER = ''
    settings = {'debug': True, 'keepBackupSessions': args.keep == 'on'}
    browser = await firefox.Firefox.launch(build=args.build, settings=settings)
    path = os.path.join(args.out, f'reload-kept-{args.keep}{args.tag}.jsonl')
    try:
        channels = [c.strip('/') for c in args.channels]
        if args.directory:
            await browser.navigate('https://www.twitch.tv/directory/all')
            await asyncio.sleep(8)
            cards = await browser.read(f"[...document.querySelectorAll({json.dumps(sel.DIRECTORY_CARD)})].map((a) => a.getAttribute('href')).slice(0, 60)") or []
            skip = {s.strip('/') for s in args.skip}
            for card in cards:
                name = (card or '').strip('/')
                if name and '/' not in name and name not in channels and name not in skip:
                    channels.append(name)
                if len(channels) >= len(args.channels) + args.directory:
                    break
        for name in channels:
            for label in ['L1'] + [f'R{i}' for i in range(1, args.reloads + 1)]:
                await browser.navigate('https://www.twitch.tv/' + name)
                loaded = time.time()
                await asyncio.sleep(WAIT_S)
                evs = await events(browser)
                record = {'channel': name, 'keep': args.keep, 'load': label, 'wall': loaded, **summarize_load(evs),
                          'events': [{k: e.get(k) for k in KEEP if e.get(k) is not None} for e in evs if e.get('type') not in ('requestFailed',)][:400]}
                with open(path, 'a', encoding='utf-8') as f:
                    f.write(json.dumps(record) + '\n')
                print(json.dumps({k: record[k] for k in ('channel', 'keep', 'load', 'inBreak', 'served', 'servedFirst', 'blankListed', 'kept', 'keptReads')}), flush=True)
            await browser.navigate('about:blank')
            await asyncio.sleep(args.gap)
    finally:
        await browser.close()


def summary(paths):
    rows = [json.loads(line) for p in paths for line in open(p, encoding='utf-8')]
    groups = collections.defaultdict(list)
    for r in rows:
        groups[(r['keep'], 'L1' if r['load'] == 'L1' else 'reload')].append(r)
    print(f"{'arm':6}{'load':8}{'loads':>6}{'in break':>10}{'served first':>14}{'blank':>8}{'kept':>6}  kept reads")
    for (keep, load), rs in sorted(groups.items()):
        brk = [r for r in rs if r['inBreak']]
        reads = collections.Counter()
        for r in rs:
            reads.update({k.split(':')[1]: v for k, v in r['keptReads'].items()})
        print(f"{keep:6}{load:8}{len(rs):>6}{len(brk):>10}{sum(r['servedFirst'] for r in brk):>14}{sum(r['blankListed'] for r in brk):>8}{sum(r['kept'] > 0 for r in rs):>6}  {dict(reads)}")
    print()
    for r in rows:
        print(f"{r['keep']:4} {r['channel'][:18]:18} {r['load']} break={int(r['inBreak'])} served={','.join(r['served']) or '-'} first={int(r['servedFirst'])} blank={r['blankListed']} kept={r['kept']} reads={dict(r['keptReads'])}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('part', choices=['run', 'summary'])
    parser.add_argument('channels', nargs='*')
    parser.add_argument('--keep', choices=['on', 'off'], default='on')
    parser.add_argument('--directory', type=int, default=0)
    parser.add_argument('--skip', nargs='*', default=[])
    parser.add_argument('--gap', type=float, default=10)
    parser.add_argument('--reloads', type=int, default=5)
    parser.add_argument('--build', default=None, help='the unpacked Firefox build (default firefox.BUILD)')
    parser.add_argument('--tag', default='')
    parser.add_argument('--out', default=os.path.expanduser(f'~/purple-recordings/{datetime.date.today()}-t865'))
    args = parser.parse_args()
    if args.part == 'summary':
        summary(args.channels)
        return
    import firefox
    args.build = args.build or firefox.BUILD
    os.makedirs(args.out, exist_ok=True)
    asyncio.run(run(args))


if __name__ == '__main__':
    main()
