"""T-871 (2026-12-10): F-63 on twitch.tv with Purple's build. A new temporary profile per load (logged out), Purple
with `debug` on, this tree's build or the 2.9.0 release in turn per channel, on channels that gave a preroll at every load
(T-869 part 6). Each load is watched SECONDS seconds; every second the page gives the <video> (currentTime, paused,
frames), Purple's events since the last sample (window.__purple.events) and the player's content gate. A preload
records each PlaybackAccessToken request the page sends under Purple's hook: its playerType and whether it carried a
device id header.

    python docs/findings/probes/page_token_purple_probe.py run <out dir> --browser firefox|brave --channel c1 c2 ...
        [--minutes M] [--seconds S] [--tag T]
    python docs/findings/probes/page_token_purple_probe.py summary <jsonl ...>

Arms: `on` is this tree's build (bun run e2e:build, F-63 on by default), `off` the 2.9.0 release unpacked
(PURPLE_OFF_FIREFOX, PURPLE_OFF_CHROMIUM), which asks the page's token as popout (F-12). Brave: PURPLE_BROWSER. Writes pagetoken-purple-<browser><tag>.jsonl
to the out dir (~/purple-recordings/...), never the repo.
"""
import argparse
import asyncio
import json
import os
import shutil
import sys
import tempfile
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'e2e'))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import archive_fallback_probe  # noqa: E402
from archive_fallback_probe import Brave  # noqa: E402

SAMPLE = archive_fallback_probe.SAMPLE.replace('outcome: e.outcome', 'outcome: e.outcome, what: e.what, status: e.status')
REPO = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..')
# on: this tree's build (F-63 on by default); off: the 2.9.0 release unpacked (F-12's popout). The page asks its token
# before the content script's settings reach it, so the setting alone cannot turn F-63 off for the first token.
BUILDS = {
    'on': {'firefox': os.path.join(REPO, 'dist', 'purple-adblock-firefox'), 'brave': os.path.join(REPO, 'dist', 'purple-adblock-chromium')},
    'off': {'firefox': os.environ.get('PURPLE_OFF_FIREFOX', ''), 'brave': os.environ.get('PURPLE_OFF_CHROMIUM', '')},
    # this tree's build with F-63's default turned off in the bundle (PURPLE_CUROFF_*), and the setting off
    'curoff': {'firefox': os.environ.get('PURPLE_CUROFF_FIREFOX', ''), 'brave': os.environ.get('PURPLE_CUROFF_CHROMIUM', '')},
}
# T-872: the same build with `skipPauseUnloaded` off (a page change tried on 2026-12-11 and taken out again)
BUILDS['curoff64off'] = BUILDS['curoff']
SETTINGS = {'on': {'debug': True}, 'off': {'debug': True}, 'curoff': {'debug': True, 'embedPageToken': False},
            'curoff64off': {'debug': True, 'embedPageToken': False, 'skipPauseUnloaded': False}}

TOKEN_SPY = r"""() => {
  window.__tok = [];
  const original = window.fetch;
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const body = init && typeof init.body === 'string' ? init.body : '';
      if (url.indexOf('gql.twitch.tv/gql') >= 0 && body.indexOf('PlaybackAccessToken') >= 0) {
        const ops = [].concat(JSON.parse(body));
        const h = new Headers(init.headers || (input && input.headers) || undefined);
        for (const op of ops) {
          if (op && op.variables && op.variables.isLive) window.__tok.push({ t: Date.now(), type: op.variables.playerType, device: h.has('X-Device-Id') || h.has('Device-ID'), auth: h.get('Authorization') });
        }
      }
    } catch (e) {}
    return original.apply(this, arguments);
  };
}"""


async def load(arm, channel, seconds, browser_name):
    profile = tempfile.mkdtemp(prefix='purple-pagetoken-')
    build = os.path.abspath(BUILDS[arm][browser_name])
    if browser_name == 'brave':
        import lib
        lib.browser_args.__defaults__ = (build,)
        browser = await Brave.launch(SETTINGS[arm], [TOKEN_SPY], profile)
    else:
        import firefox
        browser = await firefox.Firefox.launch(build=build, settings=SETTINGS[arm], preloads=[TOKEN_SPY], profile=profile)
    record = {'arm': arm, 'browser': browser_name, 'channel': channel, 'wall': time.time(), 'samples': [], 'tokens': []}
    try:
        await browser.navigate('https://www.twitch.tv/' + channel)
        end = time.time() + seconds
        while time.time() < end:
            await asyncio.sleep(1)
            sample = await browser.read(SAMPLE)
            if sample:
                record['samples'].append(sample)
        record['tokens'] = await browser.read('JSON.stringify(window.__tok || [])') or '[]'
        if isinstance(record['tokens'], str):
            record['tokens'] = json.loads(record['tokens'])
    finally:
        await browser.close()
        shutil.rmtree(profile, ignore_errors=True)
    return record


def summarize(record):
    samples = record['samples']
    events = {}
    first_ad = None
    for i, s in enumerate(samples):
        for e in s['ev']:
            events[e['type']] = events.get(e['type'], 0) + 1
            if e['type'] == 'adDetected' and first_ad is None:
                first_ad = i + 1
    moved = still = longest = 0
    started = None
    failed = sorted({(e.get('what'), e.get('status')) for s in samples for e in s['ev'] if e['type'] == 'requestFailed'}, key=str)
    for i, (prev, cur) in enumerate(zip(samples, samples[1:])):
        go = prev['ct'] is not None and cur['ct'] is not None and cur['ct'] > prev['ct'] + 0.2 and not cur['paused']
        if go and started is None:
            started = i + 2
        if started is not None:
            moved += go
            still = 0 if go else still + 1
            longest = max(longest, still)
    gates = sorted({s['gate'] for s in samples if s['gate']})
    tokens = record.get('tokens') or []
    return {'arm': record['arm'], 'browser': record['browser'], 'channel': record['channel'], 'samples': len(samples),
            'tokens': [(t['type'], t['device']) for t in tokens], 'firstAdS': first_ad, 'events': events,
            'startedS': started, 'movedS': moved, 'longestStillS': longest, 'gate': gates[:2], 'failed': failed}


async def run(args):
    path = os.path.join(args.out, f'pagetoken-purple-{args.browser}{args.tag}.jsonl')
    end = time.time() + args.minutes * 60
    turn = 0
    while time.time() < end:
        for i, channel in enumerate(args.channel):
            if time.time() >= end:
                break
            arm = args.arms[(turn + i) % len(args.arms)]
            try:
                record = await load(arm, channel, args.seconds, args.browser)
            except Exception as e:  # a load that failed (the browser, the network) does not end the run
                print(json.dumps({'channel': channel, 'error': repr(e)[:300]}), flush=True)
                continue
            with open(path, 'a', encoding='utf-8') as f:
                f.write(json.dumps(record) + '\n')
            print(json.dumps(summarize(record)), flush=True)
        turn += 1


def summary(paths):
    for path in paths:
        for line in open(path, encoding='utf-8'):
            print(json.dumps(summarize(json.loads(line))))


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='cmd', required=True)
    r = sub.add_parser('run')
    r.add_argument('out')
    r.add_argument('--browser', choices=('firefox', 'brave'), default='firefox')
    r.add_argument('--channel', nargs='+', required=True)
    r.add_argument('--minutes', type=float, default=60)
    r.add_argument('--seconds', type=int, default=60)
    r.add_argument('--tag', default='')
    r.add_argument('--arms', nargs='+', choices=sorted(BUILDS), default=['on', 'off'])
    s = sub.add_parser('summary')
    s.add_argument('paths', nargs='+')
    args = parser.parse_args()
    if args.cmd == 'run':
        asyncio.run(run(args))
    else:
        summary(args.paths)


if __name__ == '__main__':
    main()
