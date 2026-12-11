"""T-869 (2026-12-11): during a midroll, the same media playlist (its opaque path) asked on other playlist hosts, and
with path variants. No browser, logged out, the Client-ID alone (free_stream_probe.cold_session). A session per
channel is read every 5 s on its own host; while it lists ad segments, the same path is read on every other host seen
in the masters of live channels, and with `.m3u8` removed or the `/v1/` prefix changed.

    python docs/findings/probes/weaver_host_probe.py <out.jsonl> <channel> [--minutes M]
"""
import argparse
import json
import time
import urllib.parse

import free_stream_probe as p
from archive_lag_probe import live_channels


def hosts(limit=30):
    seen = set()
    for channel in live_channels(limit):
        try:
            info, uri = p.cold_session(channel, 'site@web')
        except Exception:
            continue
        if uri:
            seen.add(urllib.parse.urlsplit(uri).netloc)
    return sorted(seen)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('out')
    parser.add_argument('channel')
    parser.add_argument('--minutes', type=float, default=20)
    args = parser.parse_args()
    others = hosts()
    print(json.dumps({'hosts': others}), flush=True)
    info, uri = p.cold_session(args.channel, 'site@web')
    own = urllib.parse.urlsplit(uri)
    end = time.time() + args.minutes * 60
    while time.time() < end:
        read = p.cold_read(uri)
        row = {'wall': time.time(), 'own': read}
        if read.get('ad'):
            variants = {h: f'https://{h}{own.path}' for h in others if h != own.netloc}
            variants['noext'] = f'https://{own.netloc}{own.path.removesuffix(".m3u8")}'
            variants['v2'] = f'https://{own.netloc}{own.path.replace("/v1/", "/v2/", 1)}'
            variants['v0'] = f'https://{own.netloc}{own.path.replace("/v1/", "/", 1)}'
            row['variants'] = {name: p.cold_read(url) for name, url in variants.items()}
        with open(args.out, 'a', encoding='utf-8') as f:
            f.write(json.dumps(row) + '\n')
        summary = {k: (v.get('status'), v.get('ad'), v.get('live')) for k, v in (row.get('variants') or {}).items()}
        print(json.dumps({'ad': read.get('ad'), 'live': read.get('live'), 'rolls': read.get('rolls'), 'variants': summary}), flush=True)
        time.sleep(5)


if __name__ == '__main__':
    main()
