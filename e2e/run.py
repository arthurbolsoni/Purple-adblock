"""Runs level 2 and 3 scenarios (docs/tests.md).

    python e2e/run.py <scenario|all> [--mode extension|userscript|record] [--repeat N] [--build] [--visible] [--report FILE]
    python e2e/run.py level2 [--browser chromium|firefox] [--jobs N] [--shard I/N] [--retry] [--logs DIR]

Build first (`bun run e2e:build`, or --build). Exit code 0 when every check passed.

`--browser firefox` (T-883) runs level 2 on Firefox (PURPLE_FIREFOX); chromium, the default, on PURPLE_BROWSER or Edge.
`level2` is every level 2 scenario, each in a process of its own, `--jobs` at a time, the longest first; `--shard 2/4` the
second of four parts of about the same length (GitHub Actions, .github/workflows/tests.yml). With `--retry` a scenario
that fails runs once more, and the summary says which passed only then.
"""
import argparse
import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import firefox
import lib
import server
from scenarios import Check, registry


def unsupported(scenario, browser):
    """Why the browser cannot run the scenario (its SKIP: browser -> reason), or None."""
    return getattr(scenario, 'SKIP', {}).get(browser)


async def run_one(scenario, mode, profile, args):
    if args.browser == 'firefox':
        session = await firefox.launch_level2(visible=args.visible)
    else:
        session = await lib.launch(mode, profile=profile, visible=args.visible, debug=getattr(scenario, 'DEBUG', False))
    try:
        checks = await scenario.run(session)
    except Exception:
        checks = [Check('scenario ran to the end', False, traceback.format_exc())]
    finally:
        await session.close()
    return checks, session.observations


def shard(ids, scenarios, part):
    """The scenarios of part `I/N`: the longest first, each to the part with the least seconds so far."""
    index, count = (int(x) for x in part.split('/'))
    if not 1 <= index <= count:
        raise SystemExit(f'--shard {part}: expected I/N with I from 1 to N')
    loads, parts = [0] * count, [[] for _ in range(count)]
    for id in ids:
        k = loads.index(min(loads))
        parts[k].append(id)
        loads[k] += scenarios[id].SECONDS
    return parts[index - 1]


def run_level2(scenarios, args):
    """Every level 2 scenario of the shard, each in its own process, so its browser and sim/ are its own."""
    ids = sorted((id for id in scenarios if id.startswith('L2-')), key=lambda id: (-scenarios[id].SECONDS, id))
    ids = shard(ids, scenarios, args.shard) if args.shard else ids
    logs = args.logs or tempfile.mkdtemp(prefix='purple-level2-')
    os.makedirs(logs, exist_ok=True)

    def once(id, attempt):
        name = os.path.join(logs, f'{id}-{args.browser}' + (f'-{attempt}' if attempt > 1 else ''))
        started = time.time()
        with open(name + '.txt', 'w', encoding='utf-8') as out:
            try:
                code = subprocess.run([sys.executable, os.path.abspath(__file__), id, '--mode', 'sim', '--browser', args.browser, '--report', name + '.json'],
                                      stdout=out, stderr=subprocess.STDOUT, timeout=max(300, scenarios[id].SECONDS * 3)).returncode
            except subprocess.TimeoutExpired:
                out.write('\nstopped: over three times its usual length\n')
                code = 1
        with open(name + '.txt', encoding='utf-8') as f:
            text = f.read()
        print(f'----- {id} ({args.browser}, {time.time() - started:.0f} s)' + (f', attempt {attempt}' if attempt > 1 else ''), text.rstrip(), sep='\n', flush=True)
        return code == 0

    def one(id):
        why = unsupported(scenarios[id], args.browser)
        if why:
            return id, f'skipped: {why}'
        if once(id, 1):
            return id, 'passed'
        return id, 'passed at the second attempt' if args.retry and once(id, 2) else 'FAILED'

    with ThreadPoolExecutor(args.jobs) as pool:
        results = list(pool.map(one, ids))
    print(f'\nLevel 2 on {args.browser}' + (f', part {args.shard}' if args.shard else ''))
    lines = [f'{id} {result}: {scenarios[id].TITLE}' for id, result in sorted(results)]
    print(*lines, sep='\n')
    # GitHub Actions shows this file on the run's page
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as f:
            f.write(f'### Level 2 on {args.browser}\n\n' + ''.join(f'- {line}\n' for line in lines))
    return 1 if any(result == 'FAILED' for _, result in results) else 0


def main():
    scenarios = registry()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('scenario', choices=[*scenarios, 'all', 'level2'])
    ap.add_argument('--mode', choices=lib.MODES, help="default: every mode the scenario lists")
    ap.add_argument('--repeat', type=int, default=1)
    ap.add_argument('--build', action='store_true', help='build the extension and the userscript first')
    ap.add_argument('--visible', action='store_true', help="show Edge on the user's desktop (debugging)")
    ap.add_argument('--profile', help=f"default: {lib.PROFILE}, or a new profile per run for scenarios with FRESH_PROFILE")
    ap.add_argument('--report', help='write every check with its details as JSON')
    ap.add_argument('--browser', choices=('chromium', 'firefox'), default='chromium', help='firefox: level 2 only')
    ap.add_argument('--jobs', type=int, default=1, help='level2: scenarios at a time')
    ap.add_argument('--shard', metavar='I/N', help='level2: one of N parts')
    ap.add_argument('--retry', action='store_true', help='level2: a scenario that fails runs once more')
    ap.add_argument('--logs', metavar='DIR', help="level2: each scenario's output and report")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding='utf-8')

    if args.build:
        lib.build()
    if args.scenario == 'level2':
        return run_level2(scenarios, args)
    selected = list(scenarios.values()) if args.scenario == 'all' else [scenarios[args.scenario]]
    results = []
    if args.browser == 'firefox' and any(not s.ID.startswith('L2-') for s in selected):
        ap.error('--browser firefox runs level 2 only')
    for scenario in selected:
        if unsupported(scenario, args.browser):
            print(f'SKIP {scenario.ID} on {args.browser}: {unsupported(scenario, args.browser)}')
            continue
        for mode in [args.mode] if args.mode else scenario.MODES:
            for attempt in range(1, args.repeat + 1):
                started = time.time()
                fresh = getattr(scenario, 'FRESH_PROFILE', False) and not args.profile
                # T-813: a fresh profile sometimes enables the unpacked build after lib.EXTENSION_WAIT (3 of 37 L3-13
                # runs); such a run gets one more launch on a new fresh profile
                tries = 2 if fresh else 1
                for launch in range(1, tries + 1):
                    profile = tempfile.mkdtemp(prefix='purple-e2e-fresh-') if fresh else (args.profile or lib.PROFILE)
                    # PURPLE_PROFILE_PREFS: JSON written as a fresh profile's Default/Preferences before Edge starts, for
                    # instance {"enhanced_tracking_prevention": {"user_pref": 3}} for Strict tracking prevention (T-806)
                    if fresh and os.environ.get('PURPLE_PROFILE_PREFS'):
                        os.makedirs(os.path.join(profile, 'Default'), exist_ok=True)
                        with open(os.path.join(profile, 'Default', 'Preferences'), 'w', encoding='utf-8') as f:
                            f.write(os.environ['PURPLE_PROFILE_PREFS'])
                    try:
                        checks, observations = asyncio.run(run_one(scenario, mode, profile, args))
                        break
                    except RuntimeError as error:
                        if launch == tries or 'not enabled' not in str(error):
                            raise
                        print(f'  launch {launch}: {error}; again on a new fresh profile', flush=True)
                    finally:
                        if fresh:
                            shutil.rmtree(profile, ignore_errors=True)
                run = {'scenario': scenario.ID, 'mode': mode, 'attempt': attempt, 'launches': launch, 'seconds': round(time.time() - started),
                       'freshProfile': fresh, 'ok': all(c.ok for c in checks), 'checks': [vars(c) for c in checks],
                       'server': observations}
                results.append(run)
                print(f"{'PASS' if run['ok'] else 'FAIL'} {scenario.ID} [{mode}] #{attempt} ({run['seconds']} s) {scenario.TITLE}")
                for c in checks:
                    print(f"  {'skip' if c.skipped else 'ok  ' if c.ok else 'FAIL'} {c.name}")
                    if not c.ok:
                        print('       ' + json.dumps(c.detail, default=str)[:2000])
                for o in observations:
                    print(f"  server ({o['load']}): {server.one_line(o['server'])}")

    if args.report:
        with open(args.report, 'w', encoding='utf-8') as f:
            json.dump(results, f, indent=1, default=str)
    passed = sum(r['ok'] for r in results)
    print(f'{passed}/{len(results)} runs passed')
    return 0 if passed == len(results) else 1


if __name__ == '__main__':
    sys.exit(main())
