"""L2-25: a midroll with no clean backup and the channel's archive recording: does the player play the archive through
the break and go back to live after it (F-62, T-870)?

sim/ scenario l2-25-archive-in-break: a midroll of 30 segments (60 s) on every token, the page's 15 segments after its
first poll, every backup token at the same segments (`sharedBreaks`, B-062) and new tokens asked inside it too
(`tokensInBreak`, B-068). The channel's archive is recording (B-072): sim/ lists it on GQL, serves its master at usher
/vod/5000.m3u8 and media playlists of 10 s segments (five of the stream's files joined, the same timestamps) 2 stream
segments behind the clock, without ads. With no clean backup, Purple gives the archive's newest segments (F-62) and
restarts the player into them, then out of them when the page's playlist is clean again. Product defaults (no
SETTINGS); L2_SETTINGS='{"archiveFallback": false}' runs the control (blank segments, F-14).

Checks: the archive found and served (archiveUsed, archive segments asked from sim/, no ad segment), the video moving
through the break (it stood still at most 6 s in a row from the break's start to its end), the break ended with a
restart out of the archive, the video playing at the end.
Details: the seconds the video moved in the break, the restarts, the archive and blank segments, the backup tokens.
"""
from scenarios import Check
from scenarios import level2
from scenarios.l2_09 import longest_still
from scenarios.l2_22 import page_polls

ID = 'L2-25'
TITLE = 'a 60 s midroll with no clean backup: the archive plays through it (F-62)'
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 172
SCENARIO = 'l2-25-archive-in-break'
SEGMENT = 2
BREAK_AT, BREAK_SEGMENTS = 15, 30
WATCH = (BREAK_AT + BREAK_SEGMENTS) * SEGMENT + 60
ARCHIVE_HOST = 'archive.sim.ttvnw.net'


def moved(samples):
    """Seconds (pairs of samples) in which the video's currentTime moved forward by half a second or more."""
    return sum(1 for a, b in zip(samples, samples[1:]) if a.get('currentTime') is not None and b.get('currentTime') is not None and b['currentTime'] - a['currentTime'] >= 0.5)


async def run(session):
    w = await level2.watch(session, SCENARIO, WATCH)
    page, polls = page_polls(w)
    first = polls[0] if polls else 0
    # the samples are one a second from the page's load; the first poll is about its first second
    start, end = int(BREAK_AT * SEGMENT), int((BREAK_AT + BREAK_SEGMENTS) * SEGMENT)
    in_break = w.samples[start:end + 1]
    archive_files = [e['path'] for e in w.requests(host=ARCHIVE_HOST, path='/archive/')]
    archive_segments = [p for p in archive_files if not p.endswith('.m3u8') and not p.endswith('init-0.mp4')]
    restarts = [e.get('count') for e in w.events('archiveRestart')]
    used = w.events('archiveUsed')
    details = {
        'firstPollAt (s from scenario load)': round(first, 1), 'archiveFound': [e.get('ok') for e in w.events('archiveFound')], 'archiveUsed': [e.get('quality') for e in used],
        'archiveRestart (1 into, 0 out of)': restarts, 'archivePlaylistReads': len(archive_files) - len(archive_segments), 'archiveSegments': archive_segments[:20],
        'blankListed': sum(e.get('count') or 0 for e in w.events('blankInserted')), 'adSegmentsRequested': len(w.ad_segments_requested()),
        'movedInBreak (s)': moved(in_break), 'breakSeconds': len(in_break) - 1, 'longestStillInBreak': longest_still(in_break), 'longestStill': longest_still(w.samples[5:]),
        'backupTokens': len(w.token_requests()) - 1,
        'samplesEvery5s': [(i, s.get('currentTime'), s.get('paused'), s.get('readyState'), s.get('buffer'), s.get('latency')) for i, s in enumerate(w.samples) if i % 5 == 0],
        'events': [{k: e.get(k) for k in ('type', 'count', 'quality', 'ok', 'at')} for e in w.events() if e.get('type') not in ('adDetected', 'backupTried', 'requestFailed', 'heldRecheck')],
    }
    return level2.base_checks(w) + [
        Check('the archive found and served in the break: archiveUsed, archive segments asked from sim/, no ad segment', bool(used) and bool(archive_segments) and not w.ad_segments_requested(), details),
        Check('the video moved through the break (still at most 6 s in a row)', bool(in_break) and longest_still(in_break) <= 6, details),
        Check("Purple's break ended with a restart out of the archive", 0 in restarts, details),
    ]
