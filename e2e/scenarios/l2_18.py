"""L2-18: window.Worker kept as Purple's when another script assigns its own after Purple's hook (F-56, T-857).

sim/ scenario l2-01-live (no break). Runs (hook2, sim/page/index.html):
- nosub: after Purple's hook and before the player creates its worker, the page assigns window.Worker a class built on
  the Worker it had before Purple, with TwitchNoSub's marker in its source. F-56 puts it on top of Purple's class: a
  workerGuard event "reinserted", window.Worker the new class, and the player's worker created through it and Purple's
  injector, running Purple.
- other: the same with a class that names Twitch. F-56 refuses it: "refused", window.Worker Purple's, the worker running
  Purple.
- other with guardWorker off (the control): the class taken, the player's worker without Purple's code.
- tns-after, tns-before: TwitchNoSub's own app.js (besuper/TwitchNoSub at TNS_COMMIT, downloaded into sim/page/tns/,
  never committed) after or before Purple's bundle, as its extension injects it at document_start. After: its class
  extends Purple's (F-56 takes it as "chained"; the event is not seen, the assignment comes while the page's head is
  read, before the page sends Purple's settings and with them `debug`); before: Purple's extends its class (no
  assignment after Purple's, no event). In both the player's worker runs Purple's code and imports TwitchNoSub's
  worker patch.
Each: video playing at the end.
"""
import json
import os
import urllib.request

from scenarios import Check
from scenarios import level2

ID = 'L2-18'
TITLE = "window.Worker kept as Purple's against a later worker hook"
MODES = ('sim',)
FRESH_PROFILE = True
SECONDS = 124
WATCH = 20
TNS_COMMIT = '4b30ed4dc7cfc3588fc0ccff44f10e1640254c85'
TNS_FILES = ('app.js', 'patch_amazonworker.js')
TNS_DIR = os.path.join(os.path.dirname(__file__), '..', '..', 'sim', 'page', 'tns')
# hook2, guardWorker, workerGuard outcomes (None: not observable), window.Worker the other class, the worker runs
# Purple, the patch imported
RUNS = [
    ('nosub', True, ['reinserted'], True, True, False),
    ('other', True, ['refused'], False, True, False),
    ('other', False, ['replaced'], True, False, False),
    ('tns-after', True, None, None, True, True),
    ('tns-before', True, [], None, True, True),
]


def fetch_tns():
    os.makedirs(TNS_DIR, exist_ok=True)
    for name in TNS_FILES:
        path = os.path.join(TNS_DIR, name)
        if not os.path.exists(path):
            url = f'https://raw.githubusercontent.com/besuper/TwitchNoSub/{TNS_COMMIT}/src/{name}'
            with urllib.request.urlopen(url, timeout=30) as response, open(path, 'wb') as out:
                out.write(response.read())


async def run(session):
    checks = []
    base = os.environ.get('L2_SETTINGS') or '{}'
    for hook, guard, outcomes, kept, purple_expected, patched in RUNS:
        if hook.startswith('tns'):
            fetch_tns()
        os.environ['L2_SETTINGS'] = json.dumps({**json.loads(base), 'guardWorker': guard})
        name = f"{hook}{'' if guard else ' (guardWorker off)'}"
        w = await level2.watch(session, 'l2-01-live', WATCH, extra=f'&hook2={hook}')
        workers = w.state['workers'] or []
        purple = bool(workers) and all(x['purpleCode'] is True and x['purpleBoot'] for x in workers)
        seen = [e.get('why') for e in w.events('workerGuard')]
        detail = {'hook2': w.page.get('hook2'), 'guard': seen,
                  'workers': [{k: x.get(k) for k in ('viaInjector', 'purpleCode', 'purpleBoot', 'imports', 'errors')} for x in workers]}
        checks += [Check(f'{name}: {c.name}', c.ok, c.detail) for c in level2.base_checks(w, purple=False)]
        if outcomes is not None:
            checks.append(Check(f'{name}: workerGuard {outcomes or "none"}', seen == outcomes, detail))
        if kept is not None:
            checks.append(Check(f'{name}: window.Worker {"the new class" if kept else "Purple"}', (w.page.get('hook2') or {}).get('kept') is kept, detail))
        checks.append(Check(f"{name}: the player's worker {'runs' if purple_expected else 'does not run'} Purple", purple is purple_expected, detail))
        if patched:
            checks.append(Check(f"{name}: the player's worker imports TwitchNoSub's patch", bool(workers) and all('patch_amazonworker.js' in (x.get('imports') or []) for x in workers), detail))
    os.environ['L2_SETTINGS'] = base
    return checks
