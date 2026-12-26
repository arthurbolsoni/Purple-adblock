"""L2-22: a midroll of 240 s with no clean backup: does the player keep asking for its playlist (T-864)?

sim/ scenario l2-22-long-midroll-all-ads: a midroll of 120 segments on every token, the page's 15 segments after its
first poll, every backup token at the same segments (`sharedBreaks`, B-062), so no backup is clean during the page's break and Purple
gives blank segments (F-14) for 240 s, as on /channel-br, whose pods lasted 2 to 2.5 minutes before Twitch's held block
(B-066). A viewer's log on 2.8.1 (T-864) had breaks of 8 to 16 minutes with few blank segments, each ended by a change
of the player's playlist (a quality change, the next midroll's master): the player may stop asking for its playlist
while it gets blank segments. Product defaults (no SETTINGS); PURPLE_BUNDLE runs another build (2.8.1's).

Checks: the player asked for the page's playlist all through the break and after it (the longest gap between two of
its requests under 10 s), Purple's break ended (`blankRestart` after the blank segments), the video playing at the end.
Details: the gaps, the seconds the video stood still from the break's start, when it moved again after the break's end,
the blank segments, the backup token requests.
"""
from scenarios import Check
from scenarios import level2
from scenarios.l2_09 import longest_still

ID = 'L2-22'
TITLE = 'a 240 s midroll with no clean backup: the player keeps polling (T-864)'
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 368
SCENARIO = 'l2-22-long-midroll-all-ads'
SEGMENT = 2
BREAK_AT, BREAK_SEGMENTS, HOLD = 15, 120, 0
WATCH = (BREAK_AT + BREAK_SEGMENTS) * SEGMENT + HOLD + 75


def page_polls(w):
    """sim/'s times (s since the scenario was loaded) of the media playlist requests on the page's session: the first
    usher session (the page's own request; the backups' come after it)."""
    ushers = [e for e in w.requests(path='/api/') if e.get('session') is not None]
    if not ushers:
        return None, []
    page = ushers[0]['session']
    return page, [e['at'] / 1000 for e in w.requests(path='/v1/playlist/') if e.get('session') == page]


def gaps(times):
    return [round(b - a, 1) for a, b in zip(times, times[1:])]


async def run(session, scenario=SCENARIO, at=BREAK_AT, segments=BREAK_SEGMENTS, hold=HOLD, watch=WATCH):
    """`hold`: seconds the playlist stays held after the break's last ad segment (B-066, B-069), part of the break here."""
    w = await level2.watch(session, scenario, watch)
    page, polls = page_polls(w)
    first = polls[0] if polls else 0
    start, end = first + at * SEGMENT, first + (at + segments) * SEGMENT + hold
    inside = [t for t in polls if start - 5 <= t <= end + 60]
    longest = max(gaps(inside), default=None)
    widest = sorted(((round(b - a, 1), round(a - first, 1)) for a, b in zip(inside, inside[1:])), reverse=True)[:5]
    blank = sum(e.get('count') or 0 for e in w.events('blankInserted'))
    restarts = [e.get('count') for e in w.events('blankRestart')]
    # the samples are one a second from the page's load; the first poll is about its first second
    still = longest_still(w.samples)
    moved = next((i for i, (a, b) in enumerate(zip(w.samples, w.samples[1:])) if i > end - first + 2 and (b.get('currentTime') or 0) - (a.get('currentTime') or 0) >= 0.5), None)
    details = {
        'pagePolls': len(polls), 'pollsInBreak': len([t for t in polls if start <= t <= end]), 'longestGap': longest, 'widestGaps (gap, at s from first poll)': widest,
        'blankListed': blank, 'blankRestart': restarts, 'longestStill': still, 'firstMoveAfterBreakEnd (s from load)': moved,
        'breakEndFromLoad': round(end - first, 1), 'backupTokens': len(w.token_requests()) - 1, 'tokenRequestsInBreak': len([e for e in w.requests(host='gql.twitch.tv', path='/gql') if start <= e['at'] / 1000 <= end and 'PlaybackAccessToken' in str(e.get('body'))]), 'adSegmentsRequested': len(w.ad_segments_requested()),
        'samplesAroundEnd': w.samples[max(0, int(end - first) - 3):int(end - first) + 12],
        'samplesEvery5s': [(i, s.get('currentTime'), s.get('paused'), s.get('readyState'), s.get('buffer')) for i, s in enumerate(w.samples) if i % 5 == 0],
        'events': [{k: e.get(k) for k in ('type', 'count', 'playerType', 'at')} for e in w.events() if e.get('type') not in ('adDetected', 'backupTried', 'requestFailed', 'heldRecheck')],
    }
    return level2.base_checks(w) + [
        Check('the player asked for its playlist all through the break and the minute after it (no gap of 10 s or more)', longest is not None and longest < 10, details),
        Check('blank segments given, no ad segment requested from sim/', blank > 0 and not w.ad_segments_requested(), details),
        Check("Purple's break ended after the blank segments (blankRestart)", bool(restarts), details),
    ]
