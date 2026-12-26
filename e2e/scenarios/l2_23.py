"""L2-23: L2-22's checks on the midroll of /channel-br (B-069, T-864) with no clean backup.

sim/ scenario l2-23-channel-br-midroll: 85 ad segments on every token that enter the window, then MEDIA-SEQUENCE stays
at the first one while the playlist grows to the last (`grow`), then the playlist stays the same for 57 s (`holdMs`,
B-066), then the live window numbered past the break's end by the time held, as the three midrolls recorded on
/channel-br on 2026-12-08. Every token gets it at once (`sharedBreaks`, B-062), 15 segments after the page's first poll,
so no backup is clean and Purple gives blank segments (F-14) for the whole break. Product defaults; PURPLE_BUNDLE runs 2.8.1's
build. The break here runs to the end of the hold.
"""
from scenarios import l2_22

ID = 'L2-23'
TITLE = "the midroll of /channel-br with no clean backup: the player keeps polling (T-864)"
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 355
SCENARIO = 'l2-23-channel-br-midroll'
BREAK_AT, BREAK_SEGMENTS, HOLD = 15, 85, 57
WATCH = (BREAK_AT + BREAK_SEGMENTS) * l2_22.SEGMENT + HOLD + 75


async def run(session):
    return await l2_22.run(session, SCENARIO, BREAK_AT, BREAK_SEGMENTS, HOLD, WATCH)
