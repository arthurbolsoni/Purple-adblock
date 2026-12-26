"""L2-19: ad requests from a video on demand page answered in the page (F-47, T-852).

sim/ scenario l2-01-live (no break). Once Purple's page hooks are in (the integrity step), the isolated page moves its
own path with history.pushState, as twitch.tv does between a channel and a video (a single page app), and asks
Twitch's ad server (edge.ads.twitch.tv, bridged to sim/, which answers 204) and Amazon's (amazon-adsystem.com, which
resolves nowhere under the level 2 host rules) by fetch and by XHR, on /videos/<id>, on /<channel>/v/<id> and back on
its own path. Runs:

- defaults: F-04 (`blockCsai`) answers edge.ads.twitch.tv on every page (csaiBlocked) and F-47 (`vodAdBlock`) answers
  amazon-adsystem.com on the video on demand paths (vodAdBlocked, 4); every request there gets an empty 200, none
  reaches sim/; on the page's own path amazon-adsystem.com fails on the network;
- `blockCsai` off: F-47 alone answers the 8 requests on the video on demand paths (vodAdBlocked, 8); on the page's own
  path edge.ads.twitch.tv reaches sim/;
- `blockCsai` and `vodAdBlock` off (the control): every request goes out, edge.ads.twitch.tv to sim/ (6) and
  amazon-adsystem.com to the network, no vodAdBlocked event.
Each run: video playing at the end.
"""
import json
import os

import lib
from scenarios import Check
from scenarios import level2

ID = 'L2-19'
TITLE = 'ad requests from a video on demand page answered in the page'
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 62
WATCH = 12
MARK = 'l2-19'
EDGE = f'https://edge.ads.twitch.tv/ads?bp=preroll&e2e={MARK}'
AMAZON = f'https://aax.amazon-adsystem.com/e/dtb/bid?e2e={MARK}'
VOD_PATHS = ('/videos/2949498871', '/channel-be/v/2949498871')
KINDS = ('edgeFetch', 'edgeXhr', 'amazonFetch', 'amazonXhr')
# name, settings, vodAdBlocked events, edge.ads.twitch.tv requests at sim/
RUNS = [
    ('defaults', {}, 4, 0),
    ('blockCsai off', {'blockCsai': False}, 8, 2),
    ('blockCsai and vodAdBlock off', {'blockCsai': False, 'vodAdBlock': False}, 0, 6),
]

# every request on each path given, then on the page's own path; answers as {status, length} or {error}
PROBE = """(async (paths, edge, amazon) => {
  const viaFetch = async (url) => { try { const r = await fetch(url); return { status: r.status, length: (await r.text()).length }; } catch (e) { return { error: String(e.name || e) }; } };
  const viaXhr = (url) => new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.onload = () => resolve({ status: x.status, length: (x.responseText || '').length });
    x.onerror = () => resolve({ error: 'network' });
    x.send();
  });
  const each = async () => ({ edgeFetch: await viaFetch(edge), edgeXhr: await viaXhr(edge), amazonFetch: await viaFetch(amazon), amazonXhr: await viaXhr(amazon) });
  const own = location.pathname + location.search;
  const out = {};
  for (const path of paths) {
    history.pushState({}, '', path);
    out[path] = { path: location.pathname, ...(await each()) };
  }
  history.pushState({}, '', own);
  out.own = { path: location.pathname, ...(await each()) };
  return JSON.stringify(out);
})(%s, %s, %s)"""


def answered(r):
    return r.get('status') == 200 and r.get('length') == 0


async def run(session):
    checks = []
    base = os.environ.get('L2_SETTINGS') or '{}'
    for name, settings, vod_blocked, at_sim in RUNS:
        os.environ['L2_SETTINGS'] = json.dumps({**json.loads(base), **settings})
        probe = {}

        async def start(session, probe=probe):
            # Purple's fetch and XHR hooks go in at the page's integrity request
            for _ in range(40):
                steps = await lib.read(session.tab, "(window.__l2 && window.__l2.steps) || []")
                if steps and 'integrity' in steps:
                    break
                await session.tab.sleep(0.25)
            await session.tab.sleep(1)
            text = await lib.read(session.tab, PROBE % (json.dumps(list(VOD_PATHS)), json.dumps(EDGE), json.dumps(AMAZON)))
            probe.update(json.loads(text) if isinstance(text, str) else {})

        w = await level2.watch(session, 'l2-01-live', WATCH, at_start=start)
        reached = [e for e in w.requests(host='edge.ads.twitch.tv') if MARK in (e.get('url') or '')]
        blocked = w.events('vodAdBlocked')
        csai = w.events('csaiBlocked')
        vod = [probe.get(p) or {} for p in VOD_PATHS]
        own = probe.get('own') or {}
        detail = {'probe': probe, 'vodAdBlocked': len(blocked), 'csaiBlocked': len(csai), 'edge.ads at sim/': len(reached)}
        amazon_out = all('error' in (r.get(k) or {}) for r in [own] + ([] if vod_blocked else vod) for k in ('amazonFetch', 'amazonXhr'))
        checks += [Check(f'{name}: {c.name}', c.ok, c.detail) for c in level2.base_checks(w)]
        checks += [
            Check(f'{name}: the page path moved to each video on demand path and back', [v.get('path') for v in vod] == list(VOD_PATHS) and own.get('path', '').startswith('/page/'), detail),
            Check(f'{name}: {vod_blocked} vodAdBlocked events', len(blocked) == vod_blocked and (not blocked or blocked[-1].get('count') == vod_blocked), detail),
            Check(f'{name}: {at_sim} edge.ads.twitch.tv requests at sim/', len(reached) == at_sim, detail),
            Check(f"{name}: amazon-adsystem.com out to the network {'off' if vod_blocked else 'on'} the video on demand paths", amazon_out, detail),
        ]
        if vod_blocked:
            checks.append(Check(f'{name}: on the video on demand paths, the 8 requests answered by Purple (empty 200)', all(answered(v.get(k) or {}) for v in vod for k in KINDS), detail))
        if not settings:
            checks.append(Check(f'{name}: edge.ads.twitch.tv answered by F-04 on every path (6 csaiBlocked)', len(csai) == 6 and all(answered(r.get(k) or {}) for r in vod + [own] for k in ('edgeFetch', 'edgeXhr')), detail))
    os.environ['L2_SETTINGS'] = base
    return checks
