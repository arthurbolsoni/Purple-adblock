"""L2-16: the page recoveries F-44 and F-45 against faults the isolated page injects (T-851).

sim/ scenario l2-03-midroll: an 8-segment midroll 30 s after the token's first poll, on site and embed; the other
types play live, so Purple gives the player a backup. The page has a React root like Twitch's (react=1), so Purple's
page finds the player and its <video> (page/player-reload.ts). One run per fault (sim/page/index.html):
- nudge: 2 s into the break the <video> stops (playbackRate 0) and reads readyState 1 with media ahead. F-44 moves it
  2 s ahead: a decoderNudge event, and the fault ended by that seek.
- wedge: from the break's end the frame count stays still while the playhead moves. F-45 pauses and plays the player:
  a wedge event, the fault ended by the player's pause.
- wedge-reload: the frame count stays still through the pause and play. F-45 reloads the player: wedgeReload, the
  fault ended by setSrc.
Each run: the video playing at the end, no ad segment requested from sim/. Twitch's own case for each (a 360p backup
spliced into the stream, the decoder stopped at the splice) does not happen with sim/'s media; the faults stand in for
it so the page's wiring (F-30's break state, the player lookup, the actions) runs in a real browser.
"""
from scenarios import Check
from scenarios import level2

ID = 'L2-16'
TITLE = 'page recoveries F-44 and F-45 against injected faults'
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 249
WATCH = 75  # the break runs from 30 to 46 s after the first poll; F-45 watches 40 ticks of 600 ms after it
EXPECTED = {'nudge': ('decoderNudge', 'seek'), 'wedge': ('wedge', 'pausePlay'), 'wedge-reload': ('wedgeReload', 'reload')}


async def run(session):
    checks = []
    for fault, (event, ended) in EXPECTED.items():
        w = await level2.watch(session, 'l2-03-midroll', WATCH, extra=f'&react=1&fault={fault}')
        faults = w.page.get('faults') or []
        detail = {'faults': faults, 'react': w.page.get('react'), 'events': [(e.get('type'), e.get('count')) for e in w.events() if e.get('type') in ('decoderNudge', 'wedge', 'wedgeReload', 'driftCatchUp', 'adDetected', 'backupUsed')][:20],
                  'samples': w.samples[25:60]}
        started = any(f['event'] == 'start' for f in faults)
        end = next((f for f in faults if f['event'] == 'end'), {})
        checks += [Check(f'{fault}: {c.name}', c.ok, c.detail) for c in level2.base_checks(w)]
        checks += [
            Check(f'{fault}: no ad segment requested from sim/', not w.ad_segments_requested(), {'ads': w.ad_segments_requested()[:5]}),
            Check(f'{fault}: the fault injected', started, detail),
            Check(f'{fault}: Purple acted ({event})', bool(w.events(event)), detail),
            Check(f'{fault}: the fault ended by that action ({ended})', end.get('why') == ended, detail),
        ]
        if fault == 'wedge-reload':
            checks.append(Check('wedge-reload: pause and play, then setSrc', [r['call'] for r in w.page.get('react') or []][:3] == ['pause', 'play', 'setSrc'], detail))
    return checks
