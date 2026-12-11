"""T-869 (2026-12-10): F-62 on twitch.tv. Firefox (WebDriver BiDi, e2e/firefox.py), a new temporary profile per load
(logged out: most loads start with a preroll), Purple's build with `debug` on and the run's settings, on live channels
whose archive Twitch is recording (GQL, checked before each load). Each load is watched SECONDS seconds; every second
the page gives:
- the <video>: currentTime, paused, readyState, buffered ranges, decoded and dropped frames;
- each SourceBuffer's buffered ranges (MediaSource.prototype.addSourceBuffer wrapped by a preload), when the player
  appends from the page;
- Purple's events since the last sample (window.__purple.events): adDetected, archiveFound, archiveUsed,
  archiveRestart, backupUsed, blankInserted...;
- the text of the player's content gate (an error such as #4000), if any.

Modes (--mode):
- archive-only: no backup type (`backupPlayerTypes: []`, no autoplay, no android or home types): a break gets the
  archive or, without one, the blank segments;
- blank: the same without the archive (`archiveFallback: false`): the control;
- default: Purple's defaults (the archive after every backup type).

    python docs/findings/probes/archive_fallback_probe.py run <out dir> --mode archive-only [--browser firefox|brave]
        [--loads N] [--seconds S]
    python docs/findings/probes/archive_fallback_probe.py summary <jsonl ...>

Brave: PURPLE_BROWSER, the unpacked Chromium build (bun run e2e:build), a new profile per load. Writes
fallback-<mode>-<browser>.jsonl to the out dir (~/purple-recordings/...), never the repo.
"""
import argparse
import asyncio
import json
import os
import random
import shutil
import sys
import tempfile
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'e2e'))

from archive_lag_probe import archive_of, live_channels  # noqa: E402

MODES = {
    'archive-only': {'debug': True, 'archiveFallback': True, 'backupPlayerTypes': [], 'lowQualityFallback': False, 'androidBackups': False},
    'blank': {'debug': True, 'archiveFallback': False, 'backupPlayerTypes': [], 'lowQualityFallback': False, 'androidBackups': False},
    'default': {'debug': True},
}

SOURCE_BUFFERS = r"""() => {
  window.__sbs = [];
  const MS = window.MediaSource;
  if (!MS) return;
  const add = MS.prototype.addSourceBuffer;
  MS.prototype.addSourceBuffer = function (mime) {
    const sb = add.call(this, mime);
    try { window.__sbs.push({ mime: String(mime).slice(0, 60), sb }); if (window.__sbs.length > 6) window.__sbs.shift(); } catch (e) {}
    return sb;
  };
}"""

SAMPLE = r"""(() => {
  const v = document.querySelector('video');
  const ranges = (b) => { const out = []; try { for (let i = 0; i < b.length; i++) out.push([+b.start(i).toFixed(2), +b.end(i).toFixed(2)]); } catch (e) {} return out; };
  const q = v && v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
  const events = (window.__purple && window.__purple.events) || [];
  const from = window.__seen || 0;
  window.__seen = events.length;
  const gate = document.querySelector('[data-a-target="player-overlay-content-gate"]');
  return {
    t: Date.now(), ct: v ? +v.currentTime.toFixed(2) : null, paused: v ? v.paused : null, rs: v ? v.readyState : null,
    buf: v ? ranges(v.buffered) : [], frames: q ? q.totalVideoFrames : null, dropped: q ? q.droppedVideoFrames : null,
    sbs: (window.__sbs || []).map((s) => ({ mime: s.mime, ranges: ranges(s.sb.buffered).slice(-3) })),
    ev: events.slice(from).map((e) => ({ type: e.type, at: e.at, playerType: e.playerType, count: e.count, quality: e.quality, ok: e.ok, outcome: e.outcome })),
    gate: gate ? gate.innerText.slice(0, 160) : null,
  };
})()"""


def recording_channels(limit):
    out = []
    for channel in live_channels(limit * 3):
        if archive_of(channel).get('status') == 'RECORDING':
            out.append(channel)
        if len(out) >= limit:
            break
    return out


class Brave:
    """Brave (PURPLE_BROWSER) through nodriver with the unpacked Chromium build, the run's settings stored from its
    popup page (lib.set_extension_settings)"""

    @classmethod
    async def launch(cls, settings, preloads, profile):
        import lib
        import nodriver as uc
        lib.RECORDER = ''
        self = cls()
        self.lib = lib
        self.session = await lib.launch('extension', profile=profile)
        await lib.set_extension_settings(self.session, **settings)
        for source in preloads:
            await self.session.tab.send(uc.cdp.page.add_script_to_evaluate_on_new_document(source='(' + source + ')();'))
        return self

    async def navigate(self, url):
        await self.session.navigate(url)

    async def read(self, expression):
        try:
            return await self.lib.read(self.session.tab, expression)
        except Exception:
            return None

    async def close(self):
        await self.session.close()


async def load(mode, channel, seconds, browser_name='firefox', login=False):
    """`login`: a copy of the logged-in Firefox profile (firefox.LOGIN_PROFILE), deleted after the load."""
    profile = tempfile.mkdtemp(prefix='purple-archive-')
    if login:
        import firefox
        shutil.copytree(firefox.LOGIN_PROFILE, profile, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('lock', '.parentlock', 'parent.lock', 'cache2', 'startupCache',
                                                      'sessionstore.jsonlz4', 'sessionstore-backups', 'sessionCheckpoints.json'))
    if browser_name == 'brave':
        browser = await Brave.launch(MODES[mode], [SOURCE_BUFFERS], profile)
    else:
        import firefox
        browser = await firefox.Firefox.launch(settings=MODES[mode], preloads=[SOURCE_BUFFERS], profile=profile)
    record = {'mode': mode, 'browser': browser_name, 'login': login, 'channel': channel, 'wall': time.time(), 'archive': archive_of(channel), 'samples': []}
    try:
        await browser.navigate('https://www.twitch.tv/' + channel)
        end = time.time() + seconds
        while time.time() < end:
            await asyncio.sleep(1)
            sample = await browser.read(SAMPLE)
            if sample:
                record['samples'].append(sample)
    finally:
        await browser.close()
        shutil.rmtree(profile, ignore_errors=True)
    return record


async def run(args):
    channels = args.channel or recording_channels(40)
    random.shuffle(channels)
    path = os.path.join(args.out, f'fallback-{args.mode}-{args.browser}{"-login" if args.login else ""}{args.tag}.jsonl')
    for i in range(args.loads):
        channel = channels[i % len(channels)]
        if archive_of(channel).get('status') != 'RECORDING':
            continue
        try:
            record = await load(args.mode, channel, args.seconds, args.browser, args.login)
        except Exception as e:  # a load that failed (the browser, the network) does not end the run
            print(json.dumps({'channel': channel, 'error': repr(e)[:300]}), flush=True)
            continue
        with open(path, 'a', encoding='utf-8') as f:
            f.write(json.dumps(record) + '\n')
        print(json.dumps(summarize(record)), flush=True)


def phases(samples):
    """per sample: whether Purple was in a break (from an adDetected to the break's end: earlyRelease, the restart after
    blank segments or a restart out of the archive) and on the archive (archiveUsed or a restart into it, to a restart out of it or the
    break's end). The player polls the archive's playlist every 10 s or so, so adDetected does not come every second."""
    out = []
    in_break = on_archive = False
    for s in samples:
        for e in s['ev']:
            kind = e['type']
            if kind == 'adDetected':
                in_break = True
            if kind == 'archiveUsed' or (kind == 'archiveRestart' and e.get('count') == 1):
                in_break = on_archive = True
            if kind in ('earlyRelease', 'blankRestart') or (kind == 'archiveRestart' and e.get('count') == 0):
                in_break = on_archive = False
        out.append({'break': in_break, 'archive': on_archive})
    return out


def summarize(record):
    samples = record['samples']
    types = {}
    for s in samples:
        for e in s['ev']:
            types[e['type']] = types.get(e['type'], 0) + 1
    marks = phases(samples)
    # per phase: seconds, seconds the time moved, frames decoded, longest run of seconds it stood still
    played = {key: {'s': 0, 'moved': 0, 'frames': 0, 'still': 0} for key in ('archive', 'break', 'after')}
    run = {key: 0 for key in played}
    seen_break = False
    for prev, cur, mark in zip(samples, samples[1:], marks[1:]):
        restart = any(e['type'] == 'archiveRestart' for e in cur['ev'])
        key = 'archive' if mark['archive'] else 'break' if mark['break'] else 'after' if seen_break else None
        seen_break = seen_break or mark['break']
        if key is None:
            continue
        p = played[key]
        p['s'] += 1
        moved = prev['ct'] is not None and cur['ct'] is not None and (cur['ct'] > prev['ct'] + 0.2 or restart) and not cur['paused']
        p['moved'] += moved
        run[key] = 0 if moved or restart else run[key] + 1
        p['still'] = max(p['still'], run[key])
        if prev['frames'] is not None and cur['frames'] is not None:
            p['frames'] += max(0, cur['frames'] - prev['frames'])
    gates = sorted({s['gate'] for s in samples if s['gate']})
    tail = samples[-4:]
    return {'mode': record['mode'], 'browser': record.get('browser', 'firefox'), 'login': record.get('login', False), 'channel': record['channel'], 'events': types, 'played': played, 'gate': gates[:2],
            'endPlaying': len(tail) == 4 and all(x['ct'] is not None for x in tail) and tail[-1]['ct'] > tail[0]['ct'] and not tail[-1]['paused']}


def summary(paths):
    rows = [json.loads(line) for path in paths for line in open(path, encoding='utf-8')]
    for row in rows:
        print(json.dumps(summarize(row)))


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='command', required=True)
    r = sub.add_parser('run')
    r.add_argument('out')
    r.add_argument('--mode', choices=sorted(MODES), required=True)
    r.add_argument('--loads', type=int, default=10)
    r.add_argument('--seconds', type=int, default=120)
    r.add_argument('--channel', nargs='*', default=[])
    r.add_argument('--tag', default='')
    r.add_argument('--browser', choices=('firefox', 'brave'), default='firefox')
    r.add_argument('--login', action='store_true', help='Firefox only: a copy of the logged-in profile per load')
    s = sub.add_parser('summary')
    s.add_argument('paths', nargs='+')
    args = parser.parse_args()
    if args.command == 'run':
        os.makedirs(args.out, exist_ok=True)
        asyncio.run(run(args))
    else:
        summary(args.paths)


if __name__ == '__main__':
    main()
