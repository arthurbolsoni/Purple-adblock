"""T-858 (F-57, F-58): Purple playing the Twitch player again after pauses the viewer did not make, on twitch.tv.

A Chromium browser (PURPLE_BROWSER) with the Purple build in extension mode, a new temporary profile per run (logged
out), `debug` on, headless and muted. Open the first given channel that plays (`channel`, or the directory's channels
with `directory`), wait for the player's <video> to play, then:

1. turn off the focus emulation lib.Session.prepare turns on (with it the page reads visible in any window state) and
   minimize the window: Twitch's tab is hidden, with a real visibilitychange (a second tab in front leaves it visible
   in headless Chromium; its `document.visibilityState` is read);
2. pause the player three times, 1, 1 and 5 s apart (Twitch pausing a hidden tab, then the viewer's media key);
3. restore the window and read the <video> 2.5 s later;
4. pause it in the visible page and read it 3 s later, then play it.

`--firefox`: Firefox (PURPLE_FIREFOX) with the Purple build on a new temporary profile, through WebDriver BiDi; the
tab is hidden by a second tab opened in front (browsingContext.create) and shown again with browsingContext.activate.

Pauses and plays go through Twitch's player object (the one Purple's page/player-reload.ts finds in the React tree),
as Twitch pauses itself: a pause() on the <video> is a native call its player answers on its own, and it played the
<video> again by itself once the page was visible (2026-12-07). `--element` pauses the <video> instead.

The <video>'s paused state after each step, its pause and play events, and Purple's `playResumed` events go to
play-resume-<channel>-<label>.json in the out dir (~/purple-recordings/..., never the repo). `--setting KEY=JSON` sets
stored settings (`resumePausedPlayer=false`, `backgroundResume=false` for the controls).

    python docs/findings/probes/play_resume_probe.py <out dir> <channel|directory> [...] [--setting KEY=JSON]
"""
import argparse
import asyncio
import json
import os
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', '..', 'e2e'))
import firefox  # noqa: E402
import lib  # noqa: E402
import nodriver as uc  # noqa: E402
from scenarios import common  # noqa: E402

# the player's <video> is the page's first (its source is not always a blob: URL), as scenarios.common.SETTLED reads it
VIDEO = "document.querySelector('video')"
STATE = f"""(() => {{ const v = {VIDEO}; return {{ visibility: document.visibilityState, video: v ? {{ paused: v.paused, readyState: v.readyState, time: Math.round(v.currentTime * 10) / 10 }} : null }}; }})()"""
WATCH = f"""(() => {{ const v = {VIDEO}; if (!v || window.__probe) return !!v; const t0 = Date.now(); window.__probe = [];
  for (const type of ['pause', 'play', 'playing']) v.addEventListener(type, () => window.__probe.push([type, Date.now() - t0, document.visibilityState]));
  return true; }})()"""
# Twitch's player object, found as page/player-reload.ts finds it
PLAYER = """(() => {
  const root = document.querySelector('#root');
  if (!root) return null;
  let fiber = root._reactRootContainer?._internalRoot?.current;
  if (!fiber) { const key = Object.keys(root).find((k) => k.startsWith('__reactContainer') || k.startsWith('__reactFiber')); fiber = key ? root[key] : null; }
  const walk = (node) => {
    for (let n = node; n; n = n.sibling) {
      const s = n.stateNode;
      if (s && s.setPlayerActive && s.props && s.props.mediaPlayerInstance) return s;
      const found = n.child && walk(n.child);
      if (found) return found;
    }
    return null;
  };
  const holder = fiber && walk(fiber);
  const instance = holder?.props?.mediaPlayerInstance;
  return instance?.playerInstance ?? instance ?? null;
})()"""


def pause_js(element):
    if element:
        return f"(() => {{ const v = {VIDEO}; if (v) v.pause(); return v ? 'element' : null; }})()"
    return f"(() => {{ const p = {PLAYER}; if (!p) return null; p.pause(); return 'player'; }})()"


def play_js(element):
    if element:
        return f"(() => {{ const v = {VIDEO}; if (v) v.play().catch(() => {{}}); return v ? 'element' : null; }})()"
    return f"(() => {{ const p = {PLAYER}; if (!p) return null; p.play()?.catch?.(() => {{}}); return 'player'; }})()"
EVENTS = "JSON.stringify((window.__purple?.events ?? []).filter((e) => e.type === 'playResumed'))"


def setting(text):
    key, _, value = text.partition('=')
    return key, json.loads(value)


async def read(tab, expression):
    return await lib.read(tab, expression)


async def window_state(tab, state):
    # the focus emulation keeps the page visible: off while the window is minimized
    if state == uc.cdp.browser.WindowState.MINIMIZED:
        await tab.send(uc.cdp.emulation.set_focus_emulation_enabled(enabled=False))
    window = (await tab.send(uc.cdp.browser.get_window_for_target(tab.target_id)))[0]
    await tab.send(uc.cdp.browser.set_window_bounds(window, uc.cdp.browser.Bounds(window_state=state)))


async def one(channels, args, label):
    profile = tempfile.mkdtemp(prefix='purple-e2e-resume-')
    session = None
    out = {'settings': dict(args.setting or []), 'steps': [], 'browser': 'firefox' if args.firefox else 'chromium'}
    path = os.path.join(args.out, f'play-resume-{label}.json')
    second = None
    try:
        if args.firefox:
            session = await firefox.Firefox.launch(settings={'debug': True, **dict(args.setting or [])})
        else:
            session = await lib.launch('extension', profile=profile, debug=True)
            if args.setting:
                await lib.set_storage(session, **dict(args.setting))
        tab = session.tab

        async def hide():
            nonlocal second
            if args.firefox:
                second = (await session.send('browsingContext.create', {'type': 'tab'}))['context']
            else:
                await window_state(tab, uc.cdp.browser.WindowState.MINIMIZED)

        async def show():
            if args.firefox:
                await session.send('browsingContext.activate', {'context': session.context})
            else:
                await window_state(tab, uc.cdp.browser.WindowState.NORMAL)

        if channels == ['directory']:
            channels = await common.directory_channels(session)
        channel, outcome, gated = None, None, []
        # a channel whose <video> still plays, its time moving, 5 s after it started (one went to readyState 1 and time
        # 0 within those 5 s on 2026-12-07)
        skipped = []
        for candidate in channels + [None]:
            if candidate is None:
                channel = None
                break
            channel, outcome, more = await common.open_channel(session, ['/' + candidate.strip('/')])
            gated += more
            if outcome != 'playing':
                continue
            before = await read(tab, STATE)
            await asyncio.sleep(5)
            after = await read(tab, STATE)
            moving = all(s and s.get('video') and not s['video']['paused'] for s in (before, after)) and after['video']['time'] > before['video']['time']
            if moving:
                break
            skipped.append({'channel': channel, 'before': before, 'after': after})
        out.update(channel=channel, outcome=outcome, gated=gated, skipped=skipped)
        print('channel', channel, outcome, gated, 'skipped', skipped)
        if channel is None:
            return
        await read(tab, WATCH)

        async def step(name, wait):
            await asyncio.sleep(wait)
            state = await read(tab, STATE)
            out['steps'].append({'step': name, **(state or {})})
            print(out.get('channel'), label, name, state)

        await step('playing', 0)
        await hide()
        await step('hidden', 1)
        for name, wait in (('first hidden pause', 1), ('second hidden pause', 1), ('third hidden pause', 5)):
            out.setdefault('pausedThrough', []).append(await read(tab, pause_js(args.element)))
            await step(name, wait)
        await show()
        await step('visible again', 2.5)
        out['pausedThrough'].append(await read(tab, pause_js(args.element)))
        await step('visible pause', 3)
        await read(tab, play_js(args.element))
        await step('played by the probe', 2)
        out['timeline'] = await read(tab, 'window.__probe || []')
        events = await read(tab, EVENTS)
        out['playResumed'] = json.loads(events) if isinstance(events, str) else events
    finally:
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(out, f, indent=1)
        if session is not None:
            await session.close()
        shutil.rmtree(profile, ignore_errors=True)
    print(out.get('channel'), label, 'playResumed', [(e.get('why'), e.get('outcome')) for e in out.get('playResumed') or []])


async def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('out')
    parser.add_argument('channels', nargs='+')
    parser.add_argument('--setting', action='append', type=setting, metavar='KEY=JSON')
    parser.add_argument('--element', action='store_true', help="pause and play the <video> instead of Twitch's player")
    parser.add_argument('--firefox', action='store_true', help='Firefox (PURPLE_FIREFOX) through WebDriver BiDi')
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    label = ('-'.join(f'{k}-{v}' for k, v in (args.setting or [])) or 'default') + ('-element' if args.element else '') + ('-firefox' if args.firefox else '')
    await one(args.channels, args, label)


if __name__ == '__main__':
    asyncio.run(main())
