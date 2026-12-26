"""L2-24: a page loaded again inside a break, with the backup sessions of the page before (F-60, T-865).

sim/ scenario l2-24-reload-in-break: a midroll on every token's shared timeline (`sharedBreaks`) 12 segments after the
page's first poll, 30 segments long; the page's type gets it, the other types only when their token is asked inside it
(`tokensInBreak`, B-068: a token asked while the page is in a break is a new session with its own ad, and a session
from before stays clean through it). The page loads, and loads again RELOAD seconds later, inside the break, in the
same tab: the isolated page runs Purple's bundle as the userscript does, so the kept sessions go through the tab's
sessionStorage (`hls-kept-sessions`).

Two runs, each on a new sim/: keepBackupSessions off (the control), then the product defaults. Off, every token the
second page asks has the ad and Purple gives blank segments (F-14) until the break ends. On, the second page reads the
sessions the first page kept before any new token (the page's own type among them has the break; the others are
clean), and a backup serves its break.

Checks (defaults): the page base checks on the second page; the first page wrote its sessions to sessionStorage; the
second page adopted them and a backup it read clean served it; its break served by a backup with no blank segment and no
ad segment requested; the control gave blank segments. Details: per run, the second page's token requests, which sim/
sessions came inside the break, Purple's events.
"""
import json
import urllib.parse

import lib
import sim
from scenarios import Check
from scenarios import level2

ID = 'L2-24'
TITLE = 'a page loaded again inside a break: the kept backup sessions serve it (F-60, T-865)'
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 233
SCENARIO = 'l2-24-reload-in-break'
SEGMENT = 2
BREAK_AT, BREAK_SEGMENTS = 12, 30
RELOAD = 30
# the second page watched to 20 s after the break's end (counted from the first page's load, its first poll ~1 s on)
WATCH = (BREAK_AT + BREAK_SEGMENTS) * SEGMENT + 1 - RELOAD + 20


async def two_pages(session, settings):
    extra = '&settings=' + urllib.parse.quote(json.dumps(settings)) if settings else ''
    async with sim.running(SCENARIO) as s:
        await s.bridge(session.tab)
        url = s.page(extra=extra)
        await session.navigate(url)
        await session.tab.sleep(RELOAD)
        first = await lib.page_state(session.tab)
        stored = await lib.read(session.tab, "sessionStorage.getItem('hls-kept-sessions')")
        await session.navigate(url)
        samples = []
        for _ in range(WATCH):
            await session.tab.sleep(1)
            samples.append(await lib.read(session.tab, level2.VIDEO_SAMPLE) or {})
        state = await lib.page_state(session.tab)
        page = await lib.read(session.tab, 'window.__l2 || null') or {}
        w = level2.Watch(state=state, page=page, log=s.log(), samples=samples, bridge_errors=s.errors, bridged=len(s.bridged))
        return first, stored, w


def second_page(w):
    """sim/'s view of the second page: its usher time (the first `embed` session RELOAD seconds or more after the first
    page's; Purple's backup tokens of type `embed` come in between), the sessions created from then on (type, inside the
    break) and the token requests from then on."""
    ushers = [e for e in w.requests(path='/api/') if e.get('session') is not None]
    pages = [e for e in ushers if e.get('playerType') == 'embed']  # the page's type (F-63)
    later = [e for e in pages if pages and e['at'] >= pages[0]['at'] + RELOAD * 1000]
    if not later:
        return None, [], []
    start = later[0]['at']
    by_id = {x['id']: x for x in w.log['sessions']}
    created = [{'type': e.get('playerType'), 'inBreak': by_id.get(e['session'], {}).get('inBreak')} for e in ushers if e['at'] >= start]
    tokens = []
    for e in w.requests(host='gql.twitch.tv', path='/gql'):
        if e['at'] < start or e.get('body') is None:
            continue
        for op in e['body'] if isinstance(e['body'], list) else [e['body']]:
            if str(op.get('operationName', '')).startswith('PlaybackAccessToken'):
                tokens.append(op.get('variables', {}).get('playerType'))
    return start, created, tokens


def details(first, stored, w):
    start, created, tokens = second_page(w)
    kept = json.loads(stored) if stored else {}
    return {
        'firstPage': {
            'backupUsed': [e.get('playerType') for e in (first.get('events') or []) if e.get('type') == 'backupUsed'][:10],
            'storedSessions': {c: [x.get('type') for x in v.get('sessions', [])] for c, v in kept.items()},
        },
        'secondPage': {
            'usherAt (s since sim/ start)': round(start / 1000, 1) if start is not None else None,
            'sessionsCreated': created, 'tokensAsked': tokens,
            'keptSessions': [e.get('count') for e in w.events('keptSessions')],
            'keptReads': [(e.get('playerType'), e.get('kept')) for e in w.events('keptSessionRead')],
            'backupUsed': sorted({e.get('playerType') for e in w.events('backupUsed')}),
            'blankListed': sum(e.get('count') or 0 for e in w.events('blankInserted')),
            'adSegmentsRequested': len(w.ad_segments_requested()),
            'events': [{k: e.get(k) for k in ('type', 'count', 'playerType', 'kept', 'at')} for e in w.events() if e.get('type') not in ('adDetected', 'backupTried', 'requestFailed', 'heldRecheck')][:80],
        },
    }


async def run(session):
    off = await two_pages(session, {'keepBackupSessions': False})
    first, stored, w = await two_pages(session, None)
    d_off, d_on = details(*off), details(first, stored, w)
    on = d_on['secondPage']
    used_first = next((e.get('at') for e in w.events('backupUsed')), None)
    blank_first = next((e.get('at') for e in w.events('blankInserted')), None)
    both = {'defaults': d_on, 'keepBackupSessions off': d_off}
    return level2.base_checks(w) + [
        Check('the first page kept its backup sessions for the channel in sessionStorage', bool(d_on['firstPage']['storedSessions'].get('simchannel')), both),
        Check('the second page adopted them, read them clean (the types without the break) and was served by one of them',
              bool(on['keptSessions']) and on['keptSessions'][0] > 0 and bool(on['backupUsed']) and set(on['backupUsed']) <= {t for t, kept in on['keptReads'] if kept == 'clean'}, both),
        Check("the second page's break served by a backup, no blank segment, no ad segment requested",
              used_first is not None and blank_first is None and on['blankListed'] == 0 and on['adSegmentsRequested'] == 0, both),
        Check("control (keepBackupSessions off): the second page's new tokens came inside the break and Purple gave blank segments",
              d_off['secondPage']['blankListed'] > 0 and not d_off['secondPage']['keptSessions'], both),
    ]
