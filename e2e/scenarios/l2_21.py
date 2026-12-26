"""L2-21: every backup with ads at the page's midroll, one backup's own ad over before the page's (F-59, T-863).

sim/ scenario l2-21-held-backup-ends-first: a midroll of 12 segments on every token. The page's token (embed, F-63)
gets it 15 segments after its first poll; every backup token is 8 segments into it at its own first poll, so a backup
lists ad segments for its first 4 segments and only live segments after them, while the page's break goes on. The
backup types are `site` and `popout` (SETTINGS), without autoplay (`lowQualityFallback` off): no type is clean when
first read, and Purple gives blank segments (F-14). With `recheckHeldBackups` (F-59, on by default and in SETTINGS) the backups found with
ads are read again on their playlists at the polls where no type is clean, and the first one read twice without ads
whose newest segment moved is served (`heldBackupServed`). Run again with L2_SETTINGS='{"recheckHeldBackups": false}'
as the control: no held backup is read again or served, the backups come back through F-10's 5 s skip. Each run's
details: when the first clean backup was given after the first ad poll, the token requests during the break, the
playlist reads by session, the seconds the video stood still, the blank segments.
"""
import json
import os

from scenarios import Check
from scenarios import level2
from scenarios.l2_09 import longest_still

ID = 'L2-21'
TITLE = 'every backup with ads, one held backup clean before the page (F-59)'
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 98
WATCH = 75  # the page's break runs from 30 to 54 s after its first poll
# holdBackupTokens off (F-40): on, F-10's read every 5 s has the held token too, and whether it or F-59's read finds it clean
# first is a matter of where in a segment the polls fall (Brave the one, Firefox the other, 2026-12-26). Off, F-10 reads the
# new tokens, each with its own ad, and only F-59 reads the first one again
SETTINGS = {'backupPlayerTypes': ['site', 'popout'], 'lowQualityFallback': False, 'recheckHeldBackups': True, 'holdBackupTokens': False}
SCENARIO = 'l2-21-held-backup-ends-first'


async def run(session):
    settings = {**SETTINGS, **json.loads(os.environ.get('L2_SETTINGS') or '{}')}
    os.environ['L2_SETTINGS'] = json.dumps(settings)
    on = settings.get('recheckHeldBackups') is True
    w = await level2.watch(session, SCENARIO, WATCH)
    ads = [e.get('at') for e in w.events('adDetected') if e.get('at') is not None]
    used = [(e.get('at'), e.get('playerType')) for e in w.events('backupUsed') if e.get('at') is not None]
    served = [(e.get('at'), e.get('playerType')) for e in w.events('heldBackupServed')]
    rechecks = [e.get('count') for e in w.events('heldRecheck')]
    first_used = next((at for at, _ in used if ads and at >= ads[0]), None)
    reads = {}
    for e in w.requests(path='/v1/playlist/'):
        reads[e.get('session')] = reads.get(e.get('session'), 0) + 1
    detail = {
        'recheckHeldBackups': on,
        'firstCleanAfterFirstAdS': round((first_used - ads[0]) / 1000, 1) if first_used and ads else None,
        'served': served, 'rechecks': rechecks, 'used': [t for _, t in used][:12],
        'tokens': [t for t, _ in w.token_requests()], 'reads': reads,
        'blank': sum(e.get('count') or 0 for e in w.events('blankInserted')),
        'longestStill': longest_still(w.samples[5:]),
    }
    checks = level2.base_checks(w) + [
        Check('no ad segment requested from sim/', not w.ad_segments_requested(), {'ads': w.ad_segments_requested()[:5]}),
        Check('a clean backup given during the page\'s break', first_used is not None, detail),
    ]
    if on:
        checks.append(Check('a held backup read again and served (heldRecheck, heldBackupServed)', bool(served) and bool(rechecks), detail))
    else:
        checks.append(Check('control: no held backup read again or served', not served and not rechecks, detail))
    return checks
