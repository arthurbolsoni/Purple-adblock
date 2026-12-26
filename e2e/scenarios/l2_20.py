"""L2-20: the player played again when something other than the viewer left it paused (F-57, F-58, T-858).

Runs:
- `reload`: sim/ scenario l2-17-preroll-backup-errors as in L2-17 (site with ads, embed without a master: only blank
  segments, so F-54 reloads the player), with react=1 and reloadPause=1: the <video> pauses 500 ms after setSrc, after
  the play() that follows it. F-57 plays it 3 s after the reload: a playResumed event (why reload, played), the
  <video> not paused 5 s after setSrc; video playing at the end.
- `reload, resumePausedPlayer off` (the control): the <video> still paused 5 s after setSrc, no playResumed event.
- `hidden`: sim/ scenario l2-01-live (no break), visibility=1 (the page's visibility set by the test). In a hidden
  page the player is paused through its own pause() (the IVS player's, as Twitch's player pauses itself; its later
  pause() calls on a paused player give no new pause): F-58 plays the <video> (a playResumed hidden event), which the
  IVS player answers with a pause and a play through its core, and its core plays only once the page is visible
  again (as Twitch's on twitch.tv, 2026-12-07), so the <video> stays paused while hidden; back to visible, F-57 plays
  it (it played when the page went hidden: a focus event) and it plays; a pause in the visible page stays.
- `hidden, backgroundResume off`: no hidden event; F-57 plays it back in the visible page.
- `hidden, both off`: the pause stays through the hidden and the visible page (the player plays again by itself on
  visible only when its own state is not paused); no playResumed event.
Each run but the control: video playing at the end.
"""
import json
import os

import lib
from scenarios import Check
from scenarios import level2

ID = 'L2-20'
TITLE = 'player played again after a pause the viewer did not make'
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 450
RELOAD_WATCH = 80  # as L2-17: the session after the reload has its own preroll
HIDDEN_WATCH = 4
RELOAD_SETTINGS = {'backupPlayerTypes': ['site', 'embed'], 'lowQualityFallback': False, 'embedPageToken': False}  # as L2-17

# the player creates its <video> after the page's load: wait for it to play (15 s at most)
WAIT_PLAYING = """const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let v = document.querySelector('video');
  for (let i = 0; i < 60 && (!v || v.paused || v.readyState < 3); i++) { await wait(250); v = document.querySelector('video'); }
  if (!v) return JSON.stringify({ start: null });
  // every pause and play event of the <video> from here, ms after the start
  const t0 = Date.now(); const timeline = [];
  for (const type of ['pause', 'play', 'playing']) v.addEventListener(type, () => timeline.push([type, Date.now() - t0]));
  const pause = () => window.__player.pause();"""
# three pauses in the hidden page, back to visible, a pause in the visible page
HIDDEN_PROBE = """(async () => {
  %s
  const out = { start: { paused: v.paused, readyState: v.readyState } };
  window.__l2SetHidden(true);
  await wait(500);
  pause(); await wait(1000); out.firstHidden = v.paused;
  pause(); await wait(1000); out.secondHidden = v.paused;
  pause(); await wait(5000); out.thirdHidden = v.paused;
  window.__l2SetHidden(false); await wait(2500); out.visible = v.paused;
  pause(); await wait(3000); out.visiblePause = v.paused;
  window.__player.play(); await wait(1000); out.end = v.paused;
  out.timeline = timeline;
  return JSON.stringify(out);
})()""" % WAIT_PLAYING
# one pause in the hidden page, back to visible
OFF_PROBE = """(async () => {
  %s
  const out = { start: { paused: v.paused, readyState: v.readyState } };
  window.__l2SetHidden(true);
  await wait(500);
  pause(); await wait(3000); out.hidden = v.paused;
  window.__l2SetHidden(false); await wait(2500); out.visible = v.paused;
  if (v.paused) window.__player.play();
  await wait(1000); out.end = v.paused;
  out.timeline = timeline;
  return JSON.stringify(out);
})()""" % WAIT_PLAYING


def resumed(w):
    return [(e.get('why'), e.get('outcome')) for e in w.events('playResumed')]


async def reload_runs(session, base):
    checks = []
    for name, settings, resume in (('reload', {}, True), ('reload, resumePausedPlayer off', {'resumePausedPlayer': False}, False)):
        os.environ['L2_SETTINGS'] = json.dumps({**RELOAD_SETTINGS, **json.loads(base), **settings})

        async def start(session):
            await session.tab.sleep(1)
            await session.click()

        w = await level2.watch(session, 'l2-17-preroll-backup-errors', RELOAD_WATCH, extra='&react=1&reloadPause=1&sound=1', at_start=start)
        react = w.page.get('react') or []
        calls = [r.get('call') for r in react]
        after = [r for r in react if r.get('call') == 'after5s']
        detail = {'react': react, 'playResumed': resumed(w), 'earlyReload': len(w.events('earlyReload')), 'samples': w.samples[-4:]}
        base_checks = level2.base_checks(w)
        if not resume:
            base_checks = [c for c in base_checks if not c.name.startswith('video playing')]
        checks += [Check(f'{name}: {c.name}', c.ok, c.detail) for c in base_checks]
        checks += [
            Check(f'{name}: F-54 reloaded the player (earlyReload, setSrc), and the <video> paused after it (pausedByPlayer)', len(w.events('earlyReload')) >= 1 and 'setSrc' in calls and 'pausedByPlayer' in calls, detail),
        ]
        if resume:
            checks += [
                Check(f'{name}: the <video> playing 5 s after each setSrc', bool(after) and all(r.get('paused') is False for r in after), detail),
                Check(f'{name}: a playResumed event (reload, played) for each reload, no other', resumed(w) == [('reload', 'played')] * len(after) and bool(after), detail),
            ]
        else:
            checks += [
                Check(f'{name}: the <video> still paused 5 s after the first setSrc', bool(after) and after[0].get('paused') is True, detail),
                Check(f'{name}: no playResumed event', resumed(w) == [], detail),
            ]
    return checks


async def hidden_runs(session, base):
    checks = []
    runs = (
        ('hidden', {}, HIDDEN_PROBE, {'firstHidden': True, 'secondHidden': True, 'thirdHidden': True, 'visible': False, 'visiblePause': True, 'end': False}, ['hidden', 'focus']),
        ('hidden, backgroundResume off', {'backgroundResume': False}, OFF_PROBE, {'hidden': True, 'visible': False, 'end': False}, ['focus']),
        ('hidden, both off', {'backgroundResume': False, 'resumePausedPlayer': False}, OFF_PROBE, {'hidden': True, 'visible': True, 'end': False}, []),
    )
    for name, settings, probe_js, expected, events in runs:
        os.environ['L2_SETTINGS'] = json.dumps({**json.loads(base), **settings})
        probe = {}

        async def start(session, probe=probe, probe_js=probe_js):
            text = await lib.read(session.tab, probe_js)
            probe.update(json.loads(text) if isinstance(text, str) else {'unread': str(text)[:200]})

        w = await level2.watch(session, 'l2-01-live', HIDDEN_WATCH, extra='&react=1&visibility=1', at_start=start)
        got = {k: probe.get(k) for k in expected}
        detail = {'probe': probe, 'playResumed': resumed(w), 'visibility': [r for r in (w.page.get('react') or []) if r.get('call') == 'visibility']}
        checks += [Check(f'{name}: {c.name}', c.ok, c.detail) for c in level2.base_checks(w)]
        checks += [
            Check(f"{name}: playing before the test (readyState 3 or more)", (probe.get('start') or {}).get('paused') is False, detail),
            Check(f'{name}: the <video> paused or playing after each step as expected ({expected})', got == expected, detail),
            Check(f'{name}: playResumed events {events}', [why for why, _ in resumed(w)] == events, detail),
        ]
    return checks


async def run(session):
    base = os.environ.get('L2_SETTINGS') or '{}'
    try:
        return await hidden_runs(session, base) + await reload_runs(session, base)
    finally:
        os.environ['L2_SETTINGS'] = base
