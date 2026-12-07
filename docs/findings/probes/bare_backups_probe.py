"""T-845: backup tokens asked as chardido/twizen-adblock asks them (src/net/playback.ts, 2026-11-26): the GQL
PlaybackAccessToken with the Client-ID header alone (no Authorization, Device-ID, integrity or session headers) and the
usher v1 path with `player_type`, from outside the browser (no cookies, no page). Runs beside
`logged_in_backups_probe.py midroll` on the same channels and takes the breaks from its output file
(midroll-<profile>-<channel>.jsonl, `inBreak`).

    python docs/findings/probes/bare_backups_probe.py <out dir> <channel> [<channel> ...] [--minutes N] [--profile login-copy]

Per channel, bare-<channel>.jsonl:
- "old": one token per shape at the start (a new one when its playlist stops answering), its playlist read every
  OLD_EVERY_S: ad and live segment counts, `inBreak` as the browser session saw it at that moment;
- "fresh": when a break starts in the browser session's file, a new token per FRESH shape every FRESH_EVERY_S for
  FRESH_WAVES waves, each playlist read every second FRESH_POLLS times, with the PROGRAM-DATE-TIME of its live segments.
Recordings go to the out dir (~/purple-recordings/...), never the repo.
"""
import argparse
import json
import os
import random
import threading
import time
import urllib.parse
import urllib.request

CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'
HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'
UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0'
OLD = [('site', 'ps4'), ('autoplay', 'android'), ('site', 'web'), ('picture-by-picture', 'web')]
FRESH = [('site', 'ps4'), ('autoplay', 'android'), ('site', 'web')]
OLD_EVERY_S, FRESH_EVERY_S, FRESH_WAVES, FRESH_POLLS = 5, 6, 8, 10
lock = threading.Lock()


def label(shape):
    return f'{shape[0]}/{shape[1]}~bare'


def http(url, body=None, headers=None):
    request = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'User-Agent': UA, **(headers or {})})
    with urllib.request.urlopen(request, timeout=10) as response:
        return response.status, response.read().decode('utf-8', 'replace')


def media_uri(channel, shape):
    """the 480p (else the first) media playlist of a master asked as twizen asks it, or None"""
    body = {'operationName': 'PlaybackAccessToken', 'extensions': {'persistedQuery': {'version': 1, 'sha256Hash': HASH}},
            'variables': {'isLive': True, 'login': channel, 'isVod': False, 'vodID': '', 'playerType': shape[0], 'platform': shape[1]}}
    _, text = http('https://gql.twitch.tv/gql', body, {'Client-ID': CLIENT_ID, 'Content-Type': 'application/json'})
    access = (json.loads(text).get('data') or {}).get('streamPlaybackAccessToken') or {}
    if not access.get('value'):
        return None
    params = {'platform': 'web', 'p': str(random.randint(0, 999998)), 'allow_source': 'true', 'allow_audio_only': 'true',
              'playlist_include_framerate': 'true', 'supported_codecs': 'h264', 'player_type': shape[0],
              'sig': access['signature'], 'token': access['value']}
    _, master = http(f'https://usher.ttvnw.net/api/channel/hls/{channel}.m3u8?' + urllib.parse.urlencode(params))
    lines = master.split('\n')
    variants = [(line, lines[i + 1].strip()) for i, line in enumerate(lines[:-1]) if line.startswith('#EXT-X-STREAM-INF')]
    pick = next((uri for line, uri in variants if 'x480' in line), variants[0][1] if variants else None)
    return pick


def read(uri):
    status, text = http(uri)
    ad = live = 0
    title = date = None
    dates = []
    for line in text.split('\n'):
        if line.startswith('#EXT-X-PROGRAM-DATE-TIME:'):
            date = line[25:].strip()
        elif line.startswith('#EXTINF'):
            title = (line.split(',', 1)[1] if ',' in line else '').strip()
        elif line and not line.startswith('#'):
            if title == 'live':
                live += 1
                if date:
                    dates.append(date)
            else:
                ad += 1
            title = date = None
    return {'status': status, 'ad': ad, 'live': live, 'stitched': 'CLASS="twitch-stitched-ad"' in text, 'dates': dates}


def write(path, record):
    with lock, open(path, 'a', encoding='utf-8') as f:
        f.write(json.dumps(record) + '\n')


def in_break(midroll_path):
    """inBreak of the last read the browser session wrote, or None"""
    try:
        with open(midroll_path, 'rb') as f:
            f.seek(max(0, os.path.getsize(midroll_path) - 20000))
            last = [line for line in f.read().decode('utf-8', 'replace').split('\n') if line.strip()][-1]
        return bool(json.loads(last).get('inBreak'))
    except Exception:
        return None


def fresh_session(channel, shape, number, wave, path):
    t0 = time.time()
    try:
        uri = media_uri(channel, shape)
    except Exception as e:
        uri, error = None, str(e)[:100]
    if not uri:
        write(path, {'set': 'fresh', 'channel': channel, 'break': number, 'wave': wave, 'type': label(shape), 'wall': t0, 'error': 'token'})
        return
    for _ in range(FRESH_POLLS):
        try:
            write(path, {'set': 'fresh', 'channel': channel, 'break': number, 'wave': wave, 'type': label(shape), 'wall': time.time(),
                         'sinceToken': round(time.time() - t0, 2), **read(uri)})
        except Exception as e:
            write(path, {'set': 'fresh', 'channel': channel, 'break': number, 'wave': wave, 'type': label(shape), 'wall': time.time(), 'error': str(e)[:100]})
        time.sleep(1)


def fresh_waves(channel, number, path):
    threads = []
    for wave in range(FRESH_WAVES):
        for shape in FRESH:
            thread = threading.Thread(target=fresh_session, args=(channel, shape, number, wave, path), daemon=True)
            thread.start()
            threads.append(thread)
        time.sleep(FRESH_EVERY_S)
    for thread in threads:
        thread.join()


def watch(channel, out, profile, end):
    path = os.path.join(out, f'bare-{channel}.jsonl')
    midroll_path = os.path.join(out, f'midroll-{profile}-{channel}.jsonl')
    uris = {}
    was, breaks = False, 0
    while time.time() < end:
        now = in_break(midroll_path)
        if now and not was:
            breaks += 1
            threading.Thread(target=fresh_waves, args=(channel, breaks, path), daemon=True).start()
            print(json.dumps({'channel': channel, 'breakStart': time.strftime('%H:%M:%S'), 'break': breaks}), flush=True)
        was = bool(now)
        for shape in OLD:
            try:
                if shape not in uris:
                    uris[shape] = media_uri(channel, shape)
                row = read(uris[shape]) if uris[shape] else {'error': 'token'}
                if row.get('status') != 200:
                    uris.pop(shape, None)
            except Exception as e:
                uris.pop(shape, None)
                row = {'error': str(e)[:100]}
            row.pop('dates', None)
            write(path, {'set': 'old', 'channel': channel, 'type': label(shape), 'wall': time.time(), 'inBreak': now, 'break': breaks if now else None, **row})
        time.sleep(OLD_EVERY_S)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('out')
    parser.add_argument('channels', nargs='+')
    parser.add_argument('--minutes', type=float, default=60)
    parser.add_argument('--profile', default='login-copy')
    args = parser.parse_args()
    end = time.time() + args.minutes * 60
    threads = [threading.Thread(target=watch, args=(c.strip('/'), args.out, args.profile, end)) for c in args.channels]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()


main()
