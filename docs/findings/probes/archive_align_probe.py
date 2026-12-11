"""T-869 (2026-12-10): whether a live channel's archive (its VOD, status RECORDING) lines up with the live playlist by
the stream's elapsed time, so a playlist can put the archive's segments where the live ones are. Per live channel:
- the live media playlist (a logged-out `site` token) and the archive's media playlist of the same variant;
- each live segment's elapsed time: the playlist's `#EXT-X-TWITCH-ELAPSED-SECS` plus the EXTINF before it; each
  archive segment's: the EXTINF before it (the archive starts at 0);
- the newest live segment whose start falls inside an archive segment: both downloaded (with their EXT-X-MAP for
  fMP4), the first video packet's timestamp read with ffprobe, and the timestamp minus the elapsed time compared
  between the two (equal: the same timeline);
- the same comparison through PROGRAM-DATE-TIME when both playlists have it.

    python docs/findings/probes/archive_align_probe.py <out dir> [--top N] [--channel LOGIN ...]

Writes align.jsonl to the out dir (~/purple-recordings/...), never the repo: no token, signature or URL. The segments
go to a scratch folder under the out dir and are deleted after each channel. Needs ffprobe on PATH.
"""
import argparse
import datetime
import json
import os
import shutil
import subprocess
import time
import urllib.request

from archive_lag_probe import UA, access, archive_of, http, live_channels, master, same_variant


def segments(text):
    """(elapsed start, duration, title, uri, pdt) per segment, and the playlist's EXT-X-MAP URI"""
    elapsed, pdt, duration, title, init = 0.0, None, None, '', None
    out = []
    for line in text.split('\n'):
        line = line.strip()
        if line.startswith('#EXT-X-TWITCH-ELAPSED-SECS:'):
            elapsed = float(line.split(':', 1)[1])
        elif line.startswith('#EXT-X-MAP:'):
            init = line.split('URI="', 1)[1].split('"', 1)[0]
        elif line.startswith('#EXT-X-PROGRAM-DATE-TIME:'):
            pdt = datetime.datetime.fromisoformat(line[25:].replace('Z', '+00:00')).timestamp()
        elif line.startswith('#EXTINF:'):
            duration = float(line[8:].split(',')[0])
            title = line.split(',', 1)[1] if ',' in line else ''
        elif line and not line.startswith('#'):
            out.append({'elapsed': elapsed, 'duration': duration, 'title': title, 'uri': line, 'pdt': pdt})
            elapsed += duration
            pdt = pdt + duration if pdt is not None else None
    return out, init


def absolute(uri, playlist_uri):
    return uri if uri.startswith('http') else playlist_uri.rsplit('/', 1)[0] + '/' + uri


def download(url, path):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=15) as response:
        with open(path, 'wb') as f:
            f.write(response.read())
    return path


def first_pts(segment, init=None):
    path = segment
    if init:
        path = segment + '.joined'
        with open(path, 'wb') as out:
            for part in (init, segment):
                with open(part, 'rb') as f:
                    out.write(f.read())
    result = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time',
                             '-read_intervals', '%+#1', '-of', 'csv=p=0', path], capture_output=True, text=True)
    try:
        return float(result.stdout.strip().split('\n')[0])
    except ValueError:
        return None


def compare(channel, scratch):
    row = {'channel': channel, 'wall': time.time(), **archive_of(channel)}
    if row['status'] != 'RECORDING':
        return row
    live_token, vod_token = access(channel=channel), access(vod=row['id'])
    if not (live_token and vod_token):
        row['tokens'] = [bool(live_token), bool(vod_token)]
        return row
    _, live_variants = master(f'https://usher.ttvnw.net/api/v2/channel/hls/{channel}.m3u8', live_token)
    row['vodMaster'], vod_variants = master(f'https://usher.ttvnw.net/vod/{row["id"]}.m3u8', vod_token)
    a, b = same_variant(live_variants, vod_variants)
    if not (a and b):
        return row
    _, live_text = http(a['uri'])
    _, vod_text = http(b['uri'])
    live, live_init = segments(live_text)
    vod, vod_init = segments(vod_text)
    row['resolution'] = a['resolution']
    row['fmp4'] = [live_init is not None, vod_init is not None]
    row['liveAds'] = sum(1 for s in live if not s['title'].startswith('live'))
    row['liveElapsed'] = '#EXT-X-TWITCH-ELAPSED-SECS' in live_text
    row['vodSegmentLength'] = sorted({s['duration'] for s in vod})[:3]
    if row['liveAds'] or not live or not vod:
        return row
    row['liveNewestElapsed'] = round(live[-1]['elapsed'] + live[-1]['duration'], 3)
    row['vodNewestElapsed'] = round(vod[-1]['elapsed'] + vod[-1]['duration'], 3)
    pair = None
    for segment in reversed(live):
        inside = next((v for v in reversed(vod) if v['elapsed'] <= segment['elapsed'] < v['elapsed'] + v['duration'] - 0.5), None)
        if inside:
            pair = (segment, inside)
            break
    if not pair:
        return row
    lseg, vseg = pair
    lp = download(absolute(lseg['uri'], a['uri']), os.path.join(scratch, 'live'))
    vp = download(absolute(vseg['uri'], b['uri']), os.path.join(scratch, 'vod'))
    li = download(absolute(live_init, a['uri']), os.path.join(scratch, 'live-init')) if live_init else None
    vi = download(absolute(vod_init, b['uri']), os.path.join(scratch, 'vod-init')) if vod_init else None
    live_pts, vod_pts = first_pts(lp, li), first_pts(vp, vi)
    row.update(livePts=live_pts, vodPts=vod_pts, liveSegElapsed=lseg['elapsed'], vodSegElapsed=vseg['elapsed'])
    if live_pts is not None and vod_pts is not None:
        # equal offsets: the archive and the live stream share the elapsed-time timeline
        row['offsetLive'] = round(live_pts - lseg['elapsed'], 3)
        row['offsetVod'] = round(vod_pts - vseg['elapsed'], 3)
        row['offsetDiff'] = round(row['offsetLive'] - row['offsetVod'], 3)
    if lseg['pdt'] is not None and vseg['pdt'] is not None:
        row['pdtMinusElapsedDiff'] = round((lseg['pdt'] - lseg['elapsed']) - (vseg['pdt'] - vseg['elapsed']), 3)
    return row


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('out')
    parser.add_argument('--top', type=int, default=60)
    parser.add_argument('--channel', nargs='*', default=[])
    args = parser.parse_args()
    scratch = os.path.join(args.out, 'align-scratch')
    os.makedirs(scratch, exist_ok=True)
    channels = args.channel or live_channels(args.top)
    with open(os.path.join(args.out, 'align.jsonl'), 'a') as out:
        for channel in channels:
            try:
                row = compare(channel, scratch)
            except Exception as e:  # one channel's failure does not stop the others
                row = {'channel': channel, 'error': repr(e)[:200]}
            for name in os.listdir(scratch):
                os.remove(os.path.join(scratch, name))
            out.write(json.dumps(row) + '\n')
            out.flush()
            print(channel, row.get('status'), 'fmp4' if (row.get('fmp4') or [False])[0] else 'ts', 'ads', row.get('liveAds'),
                  'live/vod newest', row.get('liveNewestElapsed'), row.get('vodNewestElapsed'),
                  'offsetDiff', row.get('offsetDiff'), 'pdtDiff', row.get('pdtMinusElapsedDiff'), row.get('error', ''), flush=True)
    shutil.rmtree(scratch, ignore_errors=True)


if __name__ == '__main__':
    main()
