"""T-868 (#116, error #4000): the codecs Twitch lists per backup type, from outside the browser (no cookies, no page,
logged out), on the live channels at the top of the directory and of its top categories. Per channel, the page's type
(site@web) first; on a channel whose master lists or leaves out a family other than AVC, every type below. Each is a
PlaybackAccessToken with the Client-ID header alone and the usher v2 path with `supported_codecs` as a page that plays
AV1, HEVC and AVC asks it (`av1,h265,h264`), then the same with `h264`:
- the variants listed: NAME, codec family (avc, hevc, av1), RESOLUTION;
- the variants left out in `com.amazon.ivs.unavailable-media`, with their filter and authorization reasons.

    python docs/findings/probes/codec_variants_probe.py <out dir> [--top N] [--channel LOGIN ...]

Writes codecs.jsonl to the out dir (~/purple-recordings/...), never the repo, and prints, per channel and type, the
families listed, those the page's type lists that the type leaves out ("missing"), and the variants left out.
"""
import argparse
import base64
import json
import os
import random
import re
import urllib.parse
import urllib.request

CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'
HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'
UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
TYPES = [('site', 'web'), ('embed', 'web'), ('popout', 'web'), ('site', 'android'), ('picture-by-picture', 'web'),
         ('autoplay', 'android')]
CODEC_SETS = ['av1,h265,h264', 'h264']


def http(url, body=None, headers=None):
    request = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'User-Agent': UA, **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, ''


def gql(body):
    _, text = http('https://gql.twitch.tv/gql', body, {'Client-ID': CLIENT_ID, 'Content-Type': 'application/json'})
    return json.loads(text) if text else {}


def top_channels(count):
    """live channels: the top 30 of the directory, then the top streams of the top 30 categories (GQL takes at most 30
    per list and pages no further without a session)"""
    logins = []
    query = 'query { streams(first: 30) { edges { node { broadcaster { login } } } } }'
    edges = (((gql({'query': query}).get('data') or {}).get('streams') or {}).get('edges')) or []
    logins += [e['node']['broadcaster']['login'] for e in edges if (e.get('node') or {}).get('broadcaster')]
    query = 'query { games(first: 30) { edges { node { streams(first: 10) { edges { node { broadcaster { login } } } } } } } }'
    games = (((gql({'query': query}).get('data') or {}).get('games') or {}).get('edges')) or []
    for game in games:
        for e in ((game['node'].get('streams') or {}).get('edges')) or []:
            if (e.get('node') or {}).get('broadcaster'):
                logins.append(e['node']['broadcaster']['login'])
    return list(dict.fromkeys(logins))[:count]


def family(codecs):
    for prefix, name in (('avc', 'avc'), ('hvc', 'hevc'), ('hev', 'hevc'), ('av01', 'av1')):
        if any(c.strip().startswith(prefix) for c in codecs.split(',')):
            return name
    return 'audio' if codecs.startswith('mp4a') else codecs or '?'


def master(channel, player_type, platform, codecs):
    body = {'operationName': 'PlaybackAccessToken', 'extensions': {'persistedQuery': {'version': 1, 'sha256Hash': HASH}},
            'variables': {'isLive': True, 'login': channel, 'isVod': False, 'vodID': '', 'playerType': player_type,
                          'platform': platform}}
    access = ((gql(body).get('data') or {}).get('streamPlaybackAccessToken')) or {}
    if not access.get('value'):
        return {'status': 'no token'}
    params = {'allow_source': 'true', 'allow_audio_only': 'true', 'fast_bread': 'true', 'p': str(random.randint(0, 9999999)),
              'platform': 'web', 'player_backend': 'mediaplayer', 'playlist_include_framerate': 'true',
              'reassignments_supported': 'true', 'supported_codecs': codecs, 'transcode_mode': 'cbr_v1',
              'sig': access['signature'], 'token': access['value']}
    status, text = http(f'https://usher.ttvnw.net/api/v2/channel/hls/{channel}.m3u8?' + urllib.parse.urlencode(params))
    if status != 200:
        return {'status': status}
    variants = []
    for line in text.split('\n'):
        if line.startswith('#EXT-X-STREAM-INF'):
            name = re.search(r'IVS-NAME="([^"]+)"', line) or re.search(r'VIDEO="([^"]+)"', line)
            codec = re.search(r'CODECS="([^"]+)"', line)
            resolution = re.search(r'RESOLUTION=(\d+x\d+)', line)
            variants.append({'name': name.group(1) if name else '?', 'family': family(codec.group(1) if codec else ''),
                             'codecs': codec.group(1) if codec else '', 'resolution': resolution.group(1) if resolution else ''})
    unavailable = []
    m = re.search(r'DATA-ID="com.amazon.ivs.unavailable-media",VALUE="([^"]+)"', text)
    if m:
        for v in json.loads(base64.b64decode(m.group(1))):
            unavailable.append({'name': v.get('NAME') or v.get('GROUP-ID'), 'family': family(v.get('CODECS') or ''),
                                'resolution': v.get('RESOLUTION'), 'filter': v.get('FILTER_REASONS'),
                                'authz': v.get('AUTHORIZATION_REASONS')})
    return {'status': 200, 'variants': variants, 'unavailable': unavailable}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('out')
    parser.add_argument('--top', type=int, default=150)
    parser.add_argument('--channel', nargs='*', default=[])
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    channels = args.channel or top_channels(args.top)
    listed = lambda r: sorted({v['family'] for v in r.get('variants', [])})
    with open(os.path.join(args.out, 'codecs.jsonl'), 'a') as out:
        def write(row):
            out.write(json.dumps(row) + '\n')
            out.flush()
            return row

        for channel in channels:
            # the page's type first; the other types only on a channel whose master lists or leaves out a family
            # other than AVC
            page = write({**master(channel, 'site', 'web', CODEC_SETS[0]), 'channel': channel, 'type': 'site@web',
                          'codecs': CODEC_SETS[0]})
            families = set(listed(page)) | {u['family'] for u in page.get('unavailable', [])}
            left = sorted({f"{u['family']} {u['resolution']} {u['filter']} {u['authz']}" for u in page.get('unavailable', [])})
            print(channel, 'site@web', listed(page) if page['status'] == 200 else page['status'], 'left out:', left or '-',
                  flush=True)
            if not families - {'avc', 'audio'}:
                continue
            for player_type, platform in TYPES:
                for codecs in CODEC_SETS:
                    if (player_type, platform, codecs) == ('site', 'web', CODEC_SETS[0]):
                        continue
                    row = write({**master(channel, player_type, platform, codecs), 'channel': channel,
                                 'type': f'{player_type}@{platform}', 'codecs': codecs})
                    left = sorted({f"{u['family']} {u['resolution']} {u['filter']} {u['authz']}" for u in row.get('unavailable', [])})
                    missing = sorted(set(listed(page)) - set(listed(row)))
                    print('   ', row['type'], codecs, listed(row) if row['status'] == 200 else row['status'],
                          'missing:', missing or '-', 'left out:', left or '-', flush=True)

if __name__ == '__main__':
    main()
