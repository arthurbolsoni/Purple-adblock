"""T-869 (2026-12-10): the archive a live channel is recording (its VOD, status RECORDING) as a source without stitched
ads, from outside the browser (no cookies, the Client-ID header alone, logged out). Per live channel (the directory's
top 30 and the top streams of its top 30 categories):
- the newest archive (GQL `user.videos(type: ARCHIVE)`), its status, and whether it began with the current stream;
- for a RECORDING one: a `videoPlaybackAccessToken` (the same persisted query as Purple's live token, isVod), the
  usher `/vod/<id>.m3u8` master, its variants (name, resolution, codecs) against the live master's, the media playlist
  of the same variant as the live one (480p30 when both list it): playlist type, segment length, container (EXT-X-MAP),
  ad markers, and how far its newest segment's end (PROGRAM-DATE-TIME + EXTINF) is behind the live playlist's, both
  read at the same moment; with --follow, both read again every 5 s for that many seconds.

    python docs/findings/probes/archive_lag_probe.py <out dir> [--top N] [--follow S] [--channel LOGIN ...]

Writes archive.jsonl to the out dir (~/purple-recordings/...), never the repo: no token, signature or URL.
"""
import argparse
import datetime
import json
import os
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request

import socket

# IPv4 only: this machine's IPv6 route comes and goes (urllib does not fall back)
_getaddrinfo = socket.getaddrinfo
socket.getaddrinfo = lambda host, port, family=0, *rest: _getaddrinfo(host, port, socket.AF_INET, *rest)

from free_stream_probe import live_channels, WEB_CID  # noqa: E402

HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'
UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0'


def http(url, body=None):
    headers = {'User-Agent': UA, 'Client-ID': WEB_CID}
    if body is not None:
        headers['Content-Type'] = 'application/json'
    request = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, ''
    except Exception:
        return 0, ''


def gql(body):
    status, text = http('https://gql.twitch.tv/gql', body)
    try:
        return json.loads(text)
    except Exception:
        return {}


def archive_of(channel):
    query = ('query { user(login: %s) { stream { createdAt } videos(first: 1, type: ARCHIVE, sort: TIME) '
             '{ edges { node { id status createdAt } } } } }') % json.dumps(channel)
    user = ((gql({'query': query}).get('data') or {}).get('user')) or {}
    edges = ((user.get('videos') or {}).get('edges')) or []
    node = edges[0]['node'] if edges else {}
    return {'streamCreatedAt': (user.get('stream') or {}).get('createdAt'), 'id': node.get('id'), 'status': node.get('status'),
            'createdAt': node.get('createdAt')}


def access(channel=None, vod=None):
    variables = {'isLive': vod is None, 'login': channel or '', 'isVod': vod is not None, 'vodID': vod or '', 'playerType': 'site', 'platform': 'web'}
    data = (gql({'operationName': 'PlaybackAccessToken', 'variables': variables,
                 'extensions': {'persistedQuery': {'version': 1, 'sha256Hash': HASH}}}).get('data')) or {}
    token = data.get('videoPlaybackAccessToken' if vod else 'streamPlaybackAccessToken') or {}
    return token if token.get('value') else None


def master(url_path, token):
    params = {'allow_source': 'true', 'allow_audio_only': 'true', 'p': str(random.randint(0, 9999999)), 'platform': 'web',
              'player_backend': 'mediaplayer', 'playlist_include_framerate': 'true', 'supported_codecs': 'h264',
              'sig': token['signature'], 'token': token['value']}
    status, text = http(url_path + '?' + urllib.parse.urlencode(params))
    variants = []
    lines = text.split('\n')
    for i, line in enumerate(lines):
        if line.startswith('#EXT-X-STREAM-INF'):
            name = (re.search(r'VIDEO="([^"]+)"', line) or re.search(r'IVS-NAME="([^"]+)"', line))
            resolution = re.search(r'RESOLUTION=(\d+x\d+)', line)
            codecs = re.search(r'CODECS="([^"]+)"', line)
            frame = re.search(r'FRAME-RATE=([\d.]+)', line)
            variants.append({'name': name.group(1) if name else None, 'resolution': resolution.group(1) if resolution else None,
                             'codecs': codecs.group(1) if codecs else None, 'frameRate': frame.group(1) if frame else None,
                             'uri': (lines[i + 1] if i + 1 < len(lines) else '').strip()})
    return status, variants


def playlist(uri):
    status, text = http(uri)
    pdt, duration, newest_end, segments, lengths = None, None, None, 0, set()
    for line in text.split('\n'):
        if line.startswith('#EXT-X-PROGRAM-DATE-TIME:'):
            pdt = datetime.datetime.fromisoformat(line[25:].replace('Z', '+00:00')).timestamp()
        elif line.startswith('#EXTINF'):
            duration = float(line.split(':')[1].split(',')[0])
            lengths.add(duration)
        elif line and not line.startswith('#'):
            segments += 1
            if pdt is not None and duration is not None:
                newest_end = pdt + duration
                pdt += duration
    kind = re.search(r'#EXT-X-PLAYLIST-TYPE:(\w+)', text)
    return {'status': status, 'type': kind.group(1) if kind else None, 'segments': segments, 'segmentLengths': sorted(lengths)[:4],
            'map': '#EXT-X-MAP' in text, 'ended': '#EXT-X-ENDLIST' in text, 'stitched': 'twitch-stitched-ad' in text,
            'adTitles': len(re.findall(r'#EXTINF:[\d.]+,(?!live)\S', text)), 'newestEnd': newest_end, 'readAt': time.time()}


def same_variant(live, vod):
    """the VOD variant matching the live one: 480p30 when both list it, else the same resolution, else the first"""
    for want in ('852x480', '1280x720', '640x360'):
        a = next((v for v in live if v['resolution'] == want), None)
        b = next((v for v in vod if v['resolution'] == want), None)
        if a and b:
            return a, b
    return (live[0], vod[0]) if live and vod else (None, None)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('out')
    parser.add_argument('--top', type=int, default=250)
    parser.add_argument('--follow', type=float, default=0)
    parser.add_argument('--channel', nargs='*', default=[])
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    channels = args.channel or live_channels(args.top)
    with open(os.path.join(args.out, 'archive.jsonl'), 'a') as out:
        for channel in channels:
            row = {'channel': channel, 'wall': time.time(), **archive_of(channel)}
            if row['status'] == 'RECORDING':
                live_token, vod_token = access(channel=channel), access(vod=row['id'])
                row['vodToken'] = vod_token is not None
                if live_token and vod_token:
                    live_status, live_variants = master(f'https://usher.ttvnw.net/api/v2/channel/hls/{channel}.m3u8', live_token)
                    vod_status, vod_variants = master(f'https://usher.ttvnw.net/vod/{row["id"]}.m3u8', vod_token)
                    row.update(liveMaster=live_status, vodMaster=vod_status,
                               liveVariants=[[v['name'], v['resolution'], v['codecs'], v['frameRate']] for v in live_variants],
                               vodVariants=[[v['name'], v['resolution'], v['codecs'], v['frameRate']] for v in vod_variants])
                    a, b = same_variant(live_variants, vod_variants)
                    if a and b:
                        row['variant'] = [a['resolution'], a['codecs'], b['codecs']]
                        reads = []
                        until = time.time() + args.follow
                        while True:
                            lp, vp = playlist(a['uri']), playlist(b['uri'])
                            lag = round(lp['newestEnd'] - vp['newestEnd'], 1) if lp['newestEnd'] and vp['newestEnd'] else None
                            reads.append({'live': lp, 'vod': vp, 'lagS': lag})
                            if time.time() >= until:
                                break
                            time.sleep(5)
                        row['reads'] = reads
            out.write(json.dumps(row) + '\n')
            out.flush()
            first = (row.get('reads') or [{}])[0]
            print(channel, row.get('status'), 'vodToken' if row.get('vodToken') else '', row.get('vodMaster', ''),
                  'lag', [r.get('lagS') for r in row.get('reads') or []], (first.get('vod') or {}).get('type'), flush=True)


if __name__ == '__main__':
    main()
