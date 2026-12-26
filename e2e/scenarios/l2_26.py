"""L2-26: the stitch at a break's end marked in place of a restart (F-65, markStitches, T-881).

sim/ scenarios l2-26-block-one-ahead and l2-26-block-four-ahead: a midroll of 8 segments on the page's token (embed,
F-63), clean on every backup. After its last ad segment the page keeps the ads at the front of its playlist for 30 s, live
segments behind them (`blockMs`, B-066), and numbers the stream 1 or 4 further ahead from there (`aheadAfterBreak`,
B-054): Purple gives that playlist without the block (F-38), and it lists the last segment the player got from the backup,
or the last few, under the numbers after its last.

Four runs, each on a new sim/: 1 segment again with the defaults (one `stitchMarked`, the segment asked again, no restart),
with markStitches off (F-28's restart), and with it and F-28 off (the control: nothing covers the segment, and the
player ends the video's buffer apart from the audio's); 4 further ahead with the defaults (over STITCH_AGAIN_MAX segments
again: F-28's restart, no mark). Level 2 runs on Chromium, which shows the picture in step in every one of them: what tells the fault is
the gap between the ends of the audio and the video SourceBuffers, the same in both browsers (T-876). Firefox's picture
against its sound is level 3's (docs/findings/probes/av_heard_probe.py).

L2_26_RUNS: the runs to do, by name, for one or two at a time (mark, restart, control, four).
"""
import json
import os

from scenarios import Check
from scenarios import level2
from scenarios.l2_09 import longest_still
from scenarios.l2_13 import again, lags, live_requests

ID = 'L2-26'
TITLE = "the stitch at a break's end marked in place of a restart (F-65, T-881)"
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 271
WATCH = 62  # the break runs from 30 to 46 s after the first poll, its block is released 4 s later
RUNS = {
    'mark': ('l2-26-block-one-ahead', {}),
    'restart': ('l2-26-block-one-ahead', {'markStitches': False}),
    'control': ('l2-26-block-one-ahead', {'markStitches': False, 'restartOnRepeat': False}),
    'four': ('l2-26-block-four-ahead', {}),
}


async def one(session, name):
    scenario, settings = RUNS[name]
    before = os.environ.get('L2_SETTINGS')
    os.environ['L2_SETTINGS'] = json.dumps({**json.loads(before or '{}'), **settings})
    try:
        w = await level2.watch(session, scenario, WATCH)
    finally:
        if before is None:
            del os.environ['L2_SETTINGS']
        else:
            os.environ['L2_SETTINGS'] = before
    lag = lags(w.state.get('mse') or [])
    detail = {'marks': [e.get('count') for e in w.events('stitchMarked')], 'repeats': [e.get('count') for e in w.events('segmentRepeat')],
              'otherRestarts': [e['type'] for e in w.events() if e['type'] in ('sequenceRestart', 'blankRestart', 'archiveRestart')],
              'released': [e.get('count') for e in w.events('earlyRelease')], 'backups': sorted({e.get('playerType') for e in w.events('backupUsed')}),
              'again': [r['segment'] for r in again(live_requests(w.log))], 'lagTail': lag[-20:][:1] + lag[-1:], 'lagTailMin': min(lag[-20:], default=None),
              'pauses': len(w.worker_pauses()), 'longestStill': longest_still(w.samples[5:]), 'latency': [s.get('latency') for s in w.samples[20::10]],
              'samples': [s.get('currentTime') for s in w.samples]}
    return w, detail


async def run(session):
    checks = []
    for name in (os.environ.get('L2_26_RUNS') or ','.join(RUNS)).split(','):
        w, d = await one(session, name)
        together = d['lagTailMin'] is not None and d['lagTailMin'] > -1.0
        checks += [Check(f'{name}: {c.name}', c.ok, c.detail, c.skipped) for c in level2.base_checks(w)]
        checks += [
            Check(f'{name}: the break served by a backup, its block released, no ad segment requested from sim/',
                  bool(d['backups']) and len(d['released']) == 1 and not w.ad_segments_requested() and not d['otherRestarts'], d),
        ]
        if name == 'mark':
            checks.append(Check('mark: one stitch marked, its segment asked again, no pause; the audio and video ends within 1 s',
                                d['marks'] == [1] and not d['repeats'] and not d['pauses'] and len(d['again']) == 1 and together, d))
        elif name == 'control':
            checks.append(Check('control: the segment asked again with no mark and no restart, the video ends over 1 s after the audio',
                                not d['marks'] and not d['repeats'] and not d['pauses'] and len(d['again']) == 1 and not together, d))
        else:
            # 4 further ahead: 3 or 4 segments again, as far as the player had got when the block was released
            counted = d['repeats'] == [1] if name == 'restart' else len(d['repeats']) == 1 and d['repeats'][0] in (3, 4)
            checks.append(Check(f"{name}: {'1 segment' if name == 'restart' else '3 or 4 segments'} again: one restart, no mark; the audio and video ends within 1 s",
                                not d['marks'] and counted and d['pauses'] == 1 and together, d))
    return checks
