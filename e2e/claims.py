"""Which channel each soak session watches, so two sessions do not open the same one (e2e/soak.py).

Each session directory (<recordings root>/<run>/<session>) holds current.txt with the channel it watches, empty when
it watches none. A session renews the file while it watches; a claim not renewed for CLAIM_FRESH s is a session that
ended without clearing it (killed, crashed) and no longer counts.

Tests (e2e/claims.spec.ts) call it with a JSON object {"fn": ..., "args": [...]} on stdin and read the JSON result.
"""
import glob
import json
import os
import sys
import time

CLAIM_FRESH = 600


def claim(directory, channel):
    with open(os.path.join(directory, 'current.txt'), 'w', encoding='utf-8', newline='') as f:
        f.write(channel or '')


def renew(directory):
    path = os.path.join(directory, 'current.txt')
    if os.path.exists(path):
        os.utime(path)


def channels_in_use(directory, now=None):
    """Channels claimed by the other sessions under the recordings root, renewed in the last CLAIM_FRESH s."""
    taken = set()
    now = time.time() if now is None else now
    root = os.path.dirname(os.path.dirname(directory))
    for path in glob.glob(os.path.join(root, '*', '*', 'current.txt')):
        if os.path.normcase(os.path.dirname(path)) == os.path.normcase(directory) or now - os.path.getmtime(path) >= CLAIM_FRESH:
            continue
        with open(path, encoding='utf-8') as f:
            channel = f.read().strip()
        if channel:
            taken.add(channel)
    return taken


if __name__ == '__main__':
    request = json.load(sys.stdin)
    result = {'channels_in_use': lambda *a: sorted(channels_in_use(*a)), 'renew': renew, 'claim': claim}[request['fn']](*request['args'])
    json.dump(result, sys.stdout)
