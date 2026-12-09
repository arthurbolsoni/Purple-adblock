"""Breaks with no clean backup in soak sessions (T-864): per fake break window, what the player asked and got and
whether the picture moved, before and after the window.

Usage: python docs/findings/probes/blank_break_probe.py <soak session dir>...

Reads the files e2e/soak.py writes (`--fake-breaks EVERY:LENGTH --fake-backup-ads`, optionally `--hide-in-breaks`):
- fake.jsonl: the windows (`fake break start`, `fake break end`);
- delivered.jsonl: each media playlist Purple gave the player's main worker (the worker with the most), with its ad
  segments (answered blank when no backup is clean, F-14);
- samples.jsonl and metrics.jsonl: the <video>'s time, paused state and readyState every drain, and its pauses;
- the Purple pause and play messages to the worker (samples' worker messages: E6, F-24, F-28, F-37's restart);
- log.jsonl: 'tab hidden' and 'tab shown' notes (--hide-in-breaks).
Per window: the polls in it and in the 120 s after its end, the longest gap between two polls from its start to 120 s
after its end, the last playlist with blank segments and the first without them (seconds from the window's end), the
pause and play messages, the tab changes, and the <video>'s time at the samples from 30 s before the window to 150 s
after it.
"""
import collections
import json
import os
import sys


def rows(path):
    if not os.path.exists(path):
        return []
    out = []
    for line in open(path, encoding='utf-8'):
        try:
            out.append(json.loads(line))
        except ValueError:
            pass
    return out


def wall_of_drain(text):
    import datetime
    return datetime.datetime.fromisoformat(text).timestamp() * 1000


def session(directory):
    print(f'== {os.path.basename(directory.rstrip("/"))}')
    fake = rows(os.path.join(directory, 'fake.jsonl'))
    delivered = [r for r in rows(os.path.join(directory, 'delivered.jsonl')) if (r.get('playlist') or {}).get('type') == 'media']
    samples = rows(os.path.join(directory, 'samples.jsonl'))
    metrics = rows(os.path.join(directory, 'metrics.jsonl'))
    notes = rows(os.path.join(directory, 'log.jsonl'))
    by_worker = collections.Counter((r['load'], r['worker']) for r in delivered)
    main = {}
    for (load, worker), n in by_worker.items():
        if n > by_worker.get((load, main.get(load)), 0):
            main[load] = worker
    polls = sorted((r['wall'], r['load'], r['playlist'].get('adSegments') or 0, r['playlist'].get('segments') or 0)
                   for r in delivered if main.get(r['load']) == r['worker'])
    # the page-relative clock of each load (performance.now()), from the delivered entries that carry both
    base = {}
    for r in delivered:
        base.setdefault(r['load'], r['wall'] - r['at'])
    messages = []
    seen = set()
    for s in samples:
        for w in s.get('workers') or []:
            for m in w.get('messages') or []:
                name = m.get('funcName')
                if name in ('pause', 'play', 'reload') and s['load'] in base:
                    key = (s['load'], m.get('at'), name)
                    if key not in seen:
                        seen.add(key)
                        messages.append((base[s['load']] + m['at'], name))
    messages.sort()
    tabs = sorted((wall_of_drain(n['wall']), n['note']) for n in notes if n.get('note') in ('tab hidden', 'tab shown'))
    video = sorted((wall_of_drain(s['drain']), (s.get('video') or {}).get('currentTime'), (s.get('video') or {}).get('paused'),
                    (s.get('video') or {}).get('readyState')) for s in samples)
    pauses = sorted((m['wall'], m['type'], m.get('hidden'), m.get('currentTime')) for m in metrics if m.get('type') == 'paused')
    windows = []
    start = None
    for f in sorted(fake, key=lambda r: r['wall']):
        if f['type'] == 'fake break start':
            start = f
        elif f['type'] == 'fake break end' and start and start.get('load') == f.get('load'):
            windows.append((start['wall'], f['wall'], f.get('load'), f.get('index')))
            start = None
    for number, (begin, end, load, index) in enumerate(windows):
        # up to the next window's start (or 600 s after this one's end)
        limit = min(end + 600000, windows[number + 1][0] if number + 1 < len(windows) else float('inf'))
        inside = [p for p in polls if begin <= p[0] <= end]
        after = [p for p in polls if end < p[0] <= min(end + 120000, limit)]
        span = [p[0] for p in polls if begin <= p[0] <= min(end + 120000, limit)]
        gap = max((b - a for a, b in zip(span, span[1:])), default=None)
        last_blank = max((p[0] for p in polls if begin <= p[0] < limit and p[2]), default=None)
        first_clean = min((p[0] for p in polls if (last_blank or end) < p[0] < limit and not p[2]), default=None)
        rel = lambda t: None if t is None else round((t - end) / 1000, 1)
        print(f'window {index} (load {load}), {round((end - begin) / 1000)} s: polls {len(inside)} in it, {len(after)} in the 120 s after;'
              f' longest gap {None if gap is None else round(gap / 1000, 1)} s; last blank {rel(last_blank)} s, first clean after it {rel(first_clean)} s')
        for t, name in messages:
            if begin - 5000 <= t <= end + 180000:
                print(f'   {rel(t):>7} s  {name}')
        for t, note in tabs:
            if begin - 10000 <= t <= end + 180000:
                print(f'   {rel(t):>7} s  {note}')
        for t, kind, hidden, ct in pauses:
            if begin - 5000 <= t <= end + 180000:
                print(f'   {rel(t):>7} s  <video> paused (hidden {hidden}) at {ct}')
        points = [(rel(t), ct, paused, ready) for t, ct, paused, ready in video if begin - 30000 <= t <= end + 150000]
        print('   video: ' + ', '.join(f'{t}s:{ct}{" P" if paused else ""} r{ready}' for t, ct, paused, ready in points))


for path in sys.argv[1:]:
    session(path)
