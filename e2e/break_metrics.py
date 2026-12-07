"""Per-break measures for e2e/soak_report.py, from a soak's recordings: the page's playback (metrics.jsonl and the
per-second player samples, e2e/playback-metrics.js), the main playlist's polls, Purple's events and the token requests.
They are what the testing variant of the reference scriptlet logs at each break
(https://github.com/ryanbr/TwitchAdSolutions, its testing variant, "[AD DEBUG]" lines):
"Ad break playback: playhead stalled N s of M s", "Playhead froze" and "moving again", "Picture Np -> Mp", "Post-break
video wedge", "Finished blocking ads" (tail past the declared end, playlist marked live before the break end, pod ads
marked, the backup that carried the break, the types with ads, fresh tokens), "Backup (type) clean N s into the break
on a fresh session / on the same session", the recovery outcomes and the "Skipped-reload check" (playhead and frames
4 s after the break, seconds behind live). Written from that list; no code is taken from the script. Standard library
only.

    echo '{"fn": "playback", "args": [...]}' | python e2e/break_metrics.py    # one function on JSON (the bun tests)
"""
import datetime
import json
import sys
from collections import Counter

RESTARTS = ('sequenceRestart', 'segmentRepeat', 'blankRestart', 'playerReloaded', 'reloadRequested')
FREEZE_FIELDS = ('where', 'ahead', 'next', 'currentTime', 'height', 'readyState', 'networkState', 'ranges', 'moreRanges',
                 'frames', 'error', 'hidden', 'loading')
SAMPLE_AGE = 3  # seconds: a player sample older than this does not stand for a moment


def when(record):
    """Seconds since the epoch: Purple's events carry `at`, the page's and the worker's records `wall` (ms), plain
    numbers are seconds already; else the drain time."""
    if isinstance(record, (int, float)):
        return record
    for key in ('at', 'wall'):
        if isinstance(record.get(key), (int, float)):
            return record[key] / 1000
    return datetime.datetime.fromisoformat(record['drain']).timestamp()


def label(t, start, end):
    """A moment against a break: 'N s in' before its end, '+N s after' from its end on."""
    return f'{t - start:.1f} s in' if t < end else f'+{t - end:.1f} s after'


def pairs(metrics, open_type, close_type):
    """[(opening event, closing event or None)] in time order: a freeze and its freezeEnd, a wedge and its wedgeEnd."""
    out, current = [], None
    for e in sorted((m for m in metrics if m['type'] in (open_type, close_type)), key=when):
        if e['type'] == open_type:
            if current:
                out.append((current, None))
            current = e
        elif current:
            out.append((current, e))
            current = None
    if current:
        out.append((current, None))
    return out


def toggles(metrics, kind):
    """[(start, end or None)] where a toggle event (hidden, loading) was on."""
    spans, start = [], None
    for e in sorted((m for m in metrics if m['type'] == kind), key=when):
        if e.get('on') and start is None:
            start = when(e)
        elif not e.get('on') and start is not None:
            spans.append((start, when(e)))
            start = None
    if start is not None:
        spans.append((start, None))
    return spans


def overlap(spans, a, b, last):
    return round(sum(max(0.0, min(last if e is None else e, b) - max(s, a)) for s, e in spans), 1)


def sample_at(samples, t):
    """The last player sample at or before t, if it is at most SAMPLE_AGE s old."""
    best = None
    for p in samples:
        if when(p) <= t:
            best = p
        else:
            break
    return best if best is not None and t - when(best) <= SAMPLE_AGE else None


def progress(first, second):
    """Playhead and frames between two player samples of one <video>; a replaced element is said as such."""
    if not first or not second:
        return None
    if first.get('element') != second.get('element'):
        return {'seconds': round(when(second) - when(first), 1), 'newElement': True, 'currentTime': second.get('currentTime')}
    frames = second.get('videoTotal') - first.get('videoTotal') if isinstance(first.get('videoTotal'), int) and isinstance(second.get('videoTotal'), int) else None
    advanced = round(second['currentTime'] - first['currentTime'], 1) if first.get('currentTime') is not None and second.get('currentTime') is not None else None
    return {'seconds': round(when(second) - when(first), 1), 'advanced': advanced, 'frames': frames, 'readyState': second.get('readyState'),
            'size': second.get('size'), 'paused': second.get('paused')}


def playback(metrics, player, start, end, before=10, after=60):
    """The page's playback from `before` s ahead of a break to `after` s past its end: seconds the playhead stood still
    during the break (paused time not counted) and after it, each freeze (where the playhead stood in the buffered
    ranges, frame counts at its onset and frames decoded during it), the picture frozen with the playhead moving,
    picture height changes, reloads (a replaced <video>), jumps, pauses, the loading state and the hidden page, seconds
    behind the end of the seekable range and the page player's latency, and the playhead and frames 4 s after the end."""
    a, b = start - before, end + after
    samples = sorted(player, key=when)
    last = max([when(m) for m in metrics] + [when(p) for p in samples] + [start])
    freezes, stalled, stalled_after = [], 0.0, 0.0
    for f, e in pairs(metrics, 'freeze', 'freezeEnd'):
        s, stop = when(f), when(e) if e else last
        if stop < a or s > b:
            continue
        stalled += max(0.0, min(stop, end) - max(s, start))
        stalled_after += max(0.0, min(stop, b) - max(s, end))
        freezes.append({'at': label(s, start, end), 'seconds': e['seconds'] if e else None, 'how': e.get('how') if e else 'not ended',
                        **{k: f.get(k) for k in FREEZE_FIELDS}, 'framesDuring': e.get('frames') if e else None})
    wedges = []
    for w, e in pairs(metrics, 'wedge', 'wedgeEnd'):
        s, stop = when(w), when(e) if e else last
        if stop < a or s > b:
            continue
        wedges.append({'at': label(s, start, end), 'seconds': e['seconds'] if e else None, 'how': e.get('how') if e else 'not ended',
                       'advanced': e.get('advanced') if e else None, 'frames': e.get('frames') if e else None,
                       'height': w.get('height'), 'readyState': w.get('readyState'), 'where': w.get('where'), 'ahead': w.get('ahead')})
    inside = sorted((m for m in metrics if a <= when(m) <= b), key=when)
    of = lambda kind: [m for m in inside if m['type'] == kind]

    def value(t, key):
        p = sample_at(samples, t)
        return p.get(key) if p else None

    def peak(key):
        return max((p[key] for p in samples if start <= when(p) <= end and isinstance(p.get(key), (int, float))), default=None)

    moments = (('start', start), ('end', end), ('after10', end + 10), ('after30', end + 30), ('after60', end + 60))
    return {
        'breakSeconds': round(end - start, 1),
        'stalledSeconds': round(stalled, 1),
        'stalledAfterSeconds': round(stalled_after, 1),
        'loadingSeconds': overlap(toggles(metrics, 'loading'), start, end, last),
        'hiddenSeconds': overlap(toggles(metrics, 'hidden'), start, end, last),
        'freezes': freezes,
        'wedges': wedges,
        'pictures': [{'at': label(when(m), start, end), 'from': m['from'], 'to': m['to']} for m in of('picture')],
        'reloads': [{'at': label(when(m), start, end), 'to': m.get('to')} for m in of('element')],
        'jumps': [{'at': label(when(m), start, end), 'seconds': m['seconds'], 'from': m['from'], 'to': m['to']} for m in of('jump')],
        'pauses': [{'at': label(when(m), start, end), 'type': m['type'], 'hidden': m.get('hidden')} for m in inside if m['type'] in ('paused', 'playing')],
        'mediaErrors': [{'at': label(when(m), start, end), 'code': m['code']} for m in of('mediaError')],
        'rates': [{'at': label(when(m), start, end), 'from': m['from'], 'to': m['to']} for m in of('rate')],
        'behind': {**{name: value(t, 'behind') for name, t in moments}, 'max': peak('behind')},
        'latency': {**{name: value(t, 'latency') for name, t in moments}, 'max': peak('latency')},
        'afterBreak': progress(sample_at(samples, end), sample_at(samples, end + 4)),
    }


def server_story(polls, start, end, detected=None):
    """The main playlist through a break. `polls`: {wall, ads, order ('L'/'A' per segment), stitched: [{_start (epoch s
    of START-DATE), DURATION, X-TV-TWITCH-AD-POD-*}]}. Gives when ad segments came, the first poll whose newest segment
    was live again while ad segments were still listed (the finished ad block held at the playlist's start), the polls
    with ad segments from then on and the seconds to the break's end, the break's end against the end the stitched-ad
    ranges declare (START-DATE + DURATION) and against the pod's (first ad + POD-FILLED-DURATION; positive: past it; the
    playlist's dates run a few seconds behind the poll's clock), the pod's ads marked by the end with the moment each
    one first showed, and Purple's detection after the first poll with ad segments."""
    polls = sorted(polls, key=lambda p: p['wall'])
    with_ads = [p for p in polls if p.get('ads')]
    first = with_ads[0]['wall'] if with_ads else None
    live = next((p for p in with_ads if (p.get('order') or '').endswith('L')), None)
    starts, ranges = {}, []
    for p in polls:
        for d in p.get('stitched') or []:
            if d.get('_start') is None:
                continue
            starts.setdefault(d['_start'], p['wall'])
            ranges.append(d)
    declared = max((d['_start'] + float(d['DURATION']) for d in ranges if d.get('DURATION')), default=None)
    filled = next((float(d['X-TV-TWITCH-AD-POD-FILLED-DURATION']) for d in ranges if d.get('X-TV-TWITCH-AD-POD-FILLED-DURATION')), None)
    first_ad = next((d['_start'] for d in ranges if d.get('X-TV-TWITCH-AD-POD-POSITION') == '0'), min(starts) if starts else None)
    lengths = [int(d['X-TV-TWITCH-AD-POD-LENGTH']) for d in ranges if (d.get('X-TV-TWITCH-AD-POD-LENGTH') or '').isdigit()]
    return {
        'adsFrom': label(first, start, end) if first is not None else None,
        'liveAgain': label(live['wall'], start, end) if live else None,
        'adPollsAfterLive': sum(1 for p in with_ads if p['wall'] >= live['wall']) if live else 0,
        'heldSeconds': round(end - live['wall'], 1) if live else None,
        'pastDeclaredEnd': round(end - declared, 1) if declared is not None else None,
        'pastPodEnd': round(end - (first_ad + filled), 1) if filled is not None and first_ad is not None else None,
        'podLength': max(lengths) if lengths else None,
        'adsMarked': len(starts),
        'markedAt': [label(w, start, end) for w in sorted(starts.values())],
        'detected': round(detected - first, 1) if detected is not None and first is not None else None,
    }


def backups(events, tokens, start, end):
    """Purple's backups through a break. `events`: Purple's events ({type, at, playerType, outcome, count, quality});
    `tokens`: [[seconds, type]] token requests (type as Purple names it, `site@android`). Per type the tries, answers
    with ads, clean ones, other outcomes, the first clean one, and each clean answer after one with ads: on a new token
    for that type asked between the two (a fresh session) or on the same one; the types given to the player in turn; the
    blank segments inserted; the token requests per type; whether no type was clean."""
    lo, hi = start - 10, end + 5
    types = {}
    last_ads = {}
    for e in sorted((e for e in events if e.get('type') == 'backupTried' and lo <= when(e) <= hi), key=when):
        kind, t = e.get('playerType'), when(e)
        row = types.setdefault(kind, {'tries': 0, 'ads': 0, 'clean': 0, 'other': Counter(), 'firstClean': None, 'cleanAfterAds': []})
        row['tries'] += 1
        if e.get('outcome') == 'ads':
            row['ads'] += 1
            last_ads[kind] = t
        elif e.get('outcome') == 'clean':
            row['clean'] += 1
            if row['firstClean'] is None:
                row['firstClean'] = label(t, start, end)
            if kind in last_ads:
                fresh = any(last_ads[kind] < when(w) <= t for w, token_type in tokens if token_type == kind)
                row['cleanAfterAds'].append({'at': label(t, start, end), 'session': 'fresh' if fresh else 'same'})
                del last_ads[kind]
        else:
            row['other'][e.get('outcome')] += 1
    for row in types.values():
        row['other'] = dict(row['other'])
    served = []
    for e in sorted((e for e in events if e.get('type') == 'backupUsed' and start - 2 <= when(e) <= hi), key=when):
        if not served or served[-1]['playerType'] != e.get('playerType'):
            served.append({'at': label(when(e), start, end), 'playerType': e.get('playerType'), 'quality': e.get('quality')})
    in_break = [e for e in events if start - 2 <= when(e) <= hi]
    return {
        'types': types,
        'allAds': (not any(row['clean'] for row in types.values())) if types else None,
        'served': served,
        'blankSegments': sum(e.get('count') or 0 for e in in_break if e.get('type') == 'blankInserted'),
        'segmentsReplaced': sum(e.get('count') or 0 for e in in_break if e.get('type') == 'segmentsReplaced'),
        'tokens': dict(Counter(token_type for w, token_type in tokens if lo <= when(w) <= hi)),
    }


def restarts(events, player, start, end, after=60):
    """Each restart or reload Purple asked from 10 s ahead of a break to `after` s past it, with the playhead and frames
    3 s and 6 s later (the reference's recovery outcome lines)."""
    samples = sorted(player, key=when)
    out = []
    for e in sorted((e for e in events if e.get('type') in RESTARTS and start - 10 <= when(e) <= end + after), key=when):
        t = when(e)
        base = sample_at(samples, t)
        out.append({'at': label(t, start, end), 'type': e['type'],
                    'after3': progress(base, sample_at(samples, t + 3)), 'after6': progress(base, sample_at(samples, t + 6))})
    return out


if __name__ == '__main__':
    request = json.load(sys.stdin)
    functions = {'playback': playback, 'server_story': server_story, 'backups': backups, 'restarts': restarts}
    json.dump(functions[request['fn']](*request['args']), sys.stdout)
