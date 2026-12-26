"""L2-17: the reload after polls with only blank segments (F-54) and the sound after Purple's reload (F-55), T-855, T-856.

sim/ scenario l2-17-preroll-backup-errors: a 14-segment preroll on every token from its first poll, the page's token starting its playlist at its first
segment (B-029), and embed answered
with a server error. The backup types are site and embed (SETTINGS): site has ads and embed has no master, so Purple
gives the player only blank segments (F-14) while a type failed for another reason than ads. After 3 such polls the
worker asks the page to reload the player: an earlyReload event and one setSrc on the page's React root (react=1);
the session after the reload gets its own preroll and no second reload comes (one per ad of the pod).

The page's player has sound (sound=1 and a click, the viewer's activation) and mutes itself 1 s after setSrc
(reloadMute=1, as Twitch's player can). F-55 gives the sound back 3 s after the reload: a muteRestored event, the
<video> unmuted at the end. The saved video-quality is Auto ({"default":"auto"}), and the reload leaves it so (the
reference script's issue #342). Video playing at the end, no ad segment requested from sim/.
"""
import json
import os

import lib
from scenarios import Check
from scenarios import level2

ID = 'L2-17'
TITLE = 'reload after polls with only blank segments, sound kept across it'
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 103
WATCH = 80  # the first preroll is cut by the reload at about 8 s; the second runs 28 s from the new session's first poll
# embedPageToken off: sim/ answers embed with an error here, and the page asks its own token as popout (F-12)
SETTINGS = {'backupPlayerTypes': ['site', 'embed'], 'lowQualityFallback': False, 'embedPageToken': False}
SCENARIO = 'l2-17-preroll-backup-errors'
AUTO = '{"default":"auto"}'


async def start(session):
    await session.tab.sleep(1)
    await session.click()
    await session.tab.evaluate(f"localStorage.setItem('video-quality', {json.dumps(AUTO)})")


async def run(session):
    os.environ['L2_SETTINGS'] = json.dumps({**SETTINGS, **json.loads(os.environ.get('L2_SETTINGS') or '{}')})
    w = await level2.watch(session, SCENARIO, WATCH, extra='&react=1&reloadMute=1&sound=1', at_start=start)
    quality = await lib.read(session.tab, "localStorage.getItem('video-quality')")
    react = w.page.get('react') or []
    reloads = [r for r in react if r['call'] == 'setSrc']
    last = w.samples[-1] if w.samples else {}
    detail = {'react': react, 'sound': w.page.get('sound'), 'events': [(e.get('type'), e.get('count'), e.get('why')) for e in w.events() if e.get('type') in ('earlyReload', 'muteRestored', 'blankInserted', 'adDetected', 'backupUsed')][:30],
              'muted': [(i, s.get('muted')) for i, s in enumerate(w.samples)][:30], 'quality': quality}
    return level2.base_checks(w) + [
        Check('no ad segment requested from sim/', not w.ad_segments_requested(), {'ads': w.ad_segments_requested()[:5]}),
        Check('the page player unmuted by the click', bool(w.page.get('sound')) and w.page['sound'].get('muted') is False, detail),
        Check('one earlyReload event and one setSrc', len(w.events('earlyReload')) == 1 and len(reloads) == 1, detail),
        Check('the player muted itself after setSrc', any(r['call'] == 'mutedByPlayer' for r in react), detail),
        Check('F-55 gave the sound back (muteRestored), unmuted at the end', bool(w.events('muteRestored')) and last.get('muted') is False, detail),
        Check('video-quality left at Auto by the reload and after it', [r.get('quality') for r in reloads] == [AUTO] and quality == AUTO, detail),
    ]
