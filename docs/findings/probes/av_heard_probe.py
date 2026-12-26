"""What a browser plays out of its speakers against the picture it shows, across the stitches between the flows of one
stream (T-876, 2026-12-26).

    python docs/findings/probes/av_heard_probe.py run <session> --channel /name --browser firefox|brave --arm flows
                                                  [every other option of av_content_probe.py run]
    python docs/findings/probes/av_heard_probe.py report <session folder> ... [--every-reading]

av_content_probe.py reads the media timeline and the browser's own clock; both can be right while the sound comes out late.
`run` is its `run` with the browser's sound recorded: a PipeWire server of the session's own (its runtime, config and
state directories in a temporary one) with one null sink and no device, so nothing is heard and the desktop's sound is left
alone; the browser's output goes to that sink, whose monitor is recorded with the wall clock. At the same time the channel's
`audio_only` flow is downloaded: the same sound with the stream's timestamps.

`report` finds each moment of the recording in that reference (normalized cross-correlation, 1.5 s windows every 0.25 s),
which gives the PTS of the sound heard, and takes the PTS of the picture shown at that moment (the frame of
requestVideoFrameCallback, placed by content as in av_content_probe.py). `gap` is picture minus sound: above 0 the sound is
late. It is printed against its median before the first stitch, per stretch of the stream: the flow each segment came from.
"""
import argparse
import bisect
import collections
import glob
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import av_content_probe as content

RATE = 16000
COARSE = 4  # samples made one for the first search

SINK = '''context.objects = [
  { factory = adapter
    args = {
      factory.name = support.null-audio-sink
      node.name = "purple_test"
      media.class = "Audio/Sink"
      audio.position = [ FL FR ]
      object.linger = true
      monitor.channel-volumes = true
      priority.session = 3000
      priority.driver = 3000
    }
  }
]
'''
NO_DEVICES = '''wireplumber.profiles = {
  main = {
    monitor.alsa = disabled
    monitor.alsa-midi = disabled
    monitor.bluez = disabled
    monitor.bluez-midi = disabled
    monitor.libcamera = disabled
    monitor.v4l2 = disabled
    support.reserve-device = disabled
    support.portal-permissionstore = disabled
  }
}
'''


class PrivateSound:
    """a sound server of the session's own, with one sink that plays into nothing"""

    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix='purple-sound-')
        for path, text in (('config/pipewire/pipewire.conf.d/10-sink.conf', SINK), ('config/wireplumber/wireplumber.conf.d/10-no-devices.conf', NO_DEVICES)):
            path = os.path.join(self.dir, path)
            os.makedirs(os.path.dirname(path))
            with open(path, 'w', encoding='utf-8') as f:
                f.write(text)
        os.makedirs(os.path.join(self.dir, 'pulse'), mode=0o700)
        os.makedirs(os.path.join(self.dir, 'state'))
        self.env = {**{k: v for k, v in os.environ.items() if k not in ('DBUS_SESSION_BUS_ADDRESS', 'PIPEWIRE_REMOTE', 'PULSE_SINK')},
                    'XDG_RUNTIME_DIR': self.dir, 'PIPEWIRE_RUNTIME_DIR': self.dir, 'PULSE_RUNTIME_PATH': os.path.join(self.dir, 'pulse'),
                    'PULSE_SERVER': f"unix:{os.path.join(self.dir, 'pulse', 'native')}", 'XDG_CONFIG_HOME': os.path.join(self.dir, 'config'),
                    'XDG_STATE_HOME': os.path.join(self.dir, 'state')}
        self.processes = []
        for command in ('pipewire', 'wireplumber', 'pipewire-pulse'):
            self.processes.append(subprocess.Popen([command], env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
            time.sleep(0.4)
        for _ in range(40):
            sinks = self.pactl('list', 'short', 'sinks')
            if 'purple_test' in sinks and len(sinks.strip().split('\n')) == 1:
                break
            time.sleep(0.25)
        else:
            self.close()
            raise RuntimeError(f'no private sink: {sinks!r}')
        self.pactl('set-default-sink', 'purple_test')

    def pactl(self, *args):
        return subprocess.run(['pactl', *args], env=self.env, capture_output=True, text=True).stdout

    def record(self, folder):
        os.makedirs(folder, exist_ok=True)
        recorder = subprocess.Popen(['parec', '-d', 'purple_test.monitor', '--format=s16le', f'--rate={RATE}', '--channels=1', '--latency-msec=20', '--raw'],
                                    env=self.env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.processes.append(recorder)

        def write():
            with open(os.path.join(folder, 'heard.raw'), 'wb') as raw, open(os.path.join(folder, 'heard.jsonl'), 'w', encoding='utf-8') as index:
                size = 0
                while chunk := recorder.stdout.read1(8192):
                    raw.write(chunk)
                    size += len(chunk)
                    index.write(json.dumps([time.time() * 1000, size // 2]) + '\n')
        threading.Thread(target=write, daemon=True).start()

    def close(self):
        for process in reversed(self.processes):
            process.terminate()
        for process in self.processes:
            try:
                process.wait(3)
            except subprocess.TimeoutExpired:
                process.kill()
        shutil.rmtree(self.dir, ignore_errors=True)


def reference(login, folder, stop):
    """the channel's audio_only flow through the session, one file a segment, named by its live number"""
    os.makedirs(folder, exist_ok=True)
    url = next(u for line, u in content.master(login, 'embed') if 'audio_only' in line)
    seen = set()
    while not stop.is_set():
        try:
            live = title = None
            index = 0
            for line in content.get(url).decode().split('\n'):
                if line.startswith('#EXT-X-TWITCH-LIVE-SEQUENCE:'):
                    live, index = int(line.split(':')[1]), 0
                elif line.startswith('#EXTINF:'):
                    title = line.split(',', 1)[1]
                elif line and not line.startswith('#'):
                    if live is not None and title == 'live' and live + index not in seen:
                        with open(os.path.join(folder, f'{live + index:09d}.ts'), 'wb') as f:
                            f.write(content.get(line))
                        seen.add(live + index)
                    index += 1
        except Exception as error:
            print('reference:', str(error)[:120], flush=True)
        stop.wait(1.5)


def run(argv):
    sys.argv = ['av_content_probe.py', 'run', *argv]
    session, channel = argv[0], argv[argv.index('--channel') + 1].strip('/')
    out = argv[argv.index('--out') + 1] if '--out' in argv else content.stamp_name()
    folder = os.path.join(out, session)
    sound = PrivateSound()
    stop = threading.Event()
    try:
        os.environ.update(sound.env)
        os.environ.pop('DBUS_SESSION_BUS_ADDRESS', None)
        # Firefox: the volume on, and PulseAudio's protocol only (no other way out)
        os.environ['PURPLE_FIREFOX_PREFS'] = json.dumps({'media.volume_scale': '1.0', 'media.cubeb.backend': 'pulse-rust'})
        sound.record(folder)
        threading.Thread(target=reference, args=(channel, os.path.join(folder, 'reference'), stop), daemon=True).start()
        if '--browser' in argv and argv[argv.index('--browser') + 1] == 'brave':
            os.environ.setdefault('PURPLE_BROWSER', '/opt/brave-bin/brave')
            if '--build' in argv:
                os.environ['PURPLE_EXTENSION_BUILD'] = os.path.abspath(argv[argv.index('--build') + 1])
            sys.path.insert(0, os.path.join(HERE, '..', '..', '..', 'e2e'))
            import lib
            plain = lib.browser_args
            lib.browser_args = lambda *a, **k: [x for x in plain(*a, **k) if x != '--mute-audio']
        return content.main()
    finally:
        stop.set()
        sound.close()


# ---- report

def decode(folder):
    """the reference as one array at RATE, its silence where a segment is missing, and the PTS of its first sample"""
    import numpy as np
    pieces = []
    files = sorted(glob.glob(os.path.join(folder, 'reference', '*.ts')))
    runs = []
    for f in files:
        n = int(os.path.basename(f)[:9])
        if runs and n == runs[-1][-1][0] + 1:
            runs[-1].append((n, f))
        else:
            runs.append([(n, f)])
    for run_ in runs:
        first = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', '-read_intervals', '%+#1', run_[0][1]],
                               capture_output=True, text=True).stdout.strip().split('\n')[0].strip(',')
        data = b''.join(open(f, 'rb').read() for _, f in run_)
        pcm = subprocess.run(['ffmpeg', '-v', 'error', '-f', 'mpegts', '-i', 'pipe:0', '-ac', '1', '-ar', str(RATE), '-f', 's16le', 'pipe:1'], input=data, capture_output=True).stdout
        pieces.append((float(first), np.frombuffer(pcm, dtype=np.int16).astype(np.float32)))
    start = pieces[0][0]
    end = max(p + len(x) / RATE for p, x in pieces)
    whole = np.zeros(int((end - start) * RATE) + 1, dtype=np.float32)
    for p, x in pieces:
        at = int(round((p - start) * RATE))
        whole[at:at + len(x)] = x[:len(whole) - at]
    return whole, start


def find(window, area):
    """where `window` is in `area` (samples) and how well it fits (1: the same sound)"""
    import numpy as np
    n = len(window)
    w = window - window.mean()
    energy = float(np.sqrt((w * w).sum()))
    if energy < 1e3 or len(area) < n:
        return None, 0.0
    size = 1 << (len(area) + n - 1).bit_length()
    product = np.fft.irfft(np.fft.rfft(area, size) * np.conj(np.fft.rfft(w, size)), size)[:len(area) - n + 1]
    sums, squares = np.cumsum(np.concatenate([[0.0], area.astype(np.float64)])), np.cumsum(np.concatenate([[0.0], area.astype(np.float64) ** 2]))
    mean = (sums[n:] - sums[:-n]) / n
    spread = np.sqrt(np.maximum(squares[n:] - squares[:-n] - n * mean * mean, 1.0))
    fit = product / (spread * energy)
    best = int(np.argmax(fit))
    return best, float(fit[best])


def readings(folder, step=0.25, span=1.5):
    """[(wall ms, PTS of the picture shown, PTS of the sound heard, fit, load)]"""
    import numpy as np
    ref, start = decode(folder)
    small = lambda x: x[:len(x) // COARSE * COARSE].reshape(-1, COARSE).mean(1)
    coarse = small(ref)
    heard = np.fromfile(os.path.join(folder, 'heard.raw'), dtype=np.int16).astype(np.float32)
    index = content.rows(os.path.join(folder, 'heard.jsonl'))
    # the wall time of sample 0: the arrivals run at the recording's rate, a little late at times
    zero = statistics.median(w - n * 1000 / RATE for w, n in index[len(index) // 10:])
    shown = pictures(folder)
    out, last = [], None
    half = int(span * RATE / 2)
    walls = [x[0] for x in shown]
    t = walls[0] if walls else 0
    while walls and t < walls[-1]:
        i = bisect.bisect_right(walls, t)
        t += step * 1000
        if i >= len(walls) or walls[i] - (t - step * 1000) > 300:
            continue
        wall, pts, load = shown[i]
        at = int((wall - zero) * RATE / 1000)
        window = heard[max(0, at - half):at + half]
        if len(window) < 2 * half:
            continue
        # around the picture's own place first, then 40 s to each side: at a quarter of the rate, then to the sample
        centre, place, fit = int((pts - start) * RATE), None, 0.0
        for reach in (12, 40):
            low = max(0, centre - half - reach * RATE) // COARSE
            rough, near = find(small(window), coarse[low:(centre + half + reach * RATE) // COARSE])
            if rough is None or near < 0.4:
                continue
            low = max(0, (low + rough) * COARSE - 2 * COARSE)
            place, fit = find(window, ref[low:low + len(window) + 4 * COARSE])
            if fit >= 0.5:
                break
        if place is None:
            continue
        out.append((wall, pts, start + (low + place + half) / RATE, fit, load))
    return out


def pictures(folder):
    """[(wall ms the frame is shown, its PTS, load)], from the frame callbacks and the media appended"""
    index = {}
    for r in content.rows(f'{folder}/av_ts.jsonl'):
        keys = index.setdefault(r['load'], {})
        for key, pts in r['video']:
            keys.setdefault(key, []).append(pts / 90000)
    events = [(r['wall'], 0, r) for r in content.rows(f'{folder}/av_appends.jsonl')] + [(r['wall'], 1, r) for r in content.rows(f'{folder}/av_frames.jsonl')]
    tracks, expected, out = {}, {}, []
    for wall, kind, r in sorted(events, key=lambda e: (e[0], e[1])):
        track = tracks.setdefault((r['load'], r.get('sb')), content.Track()) if kind == 0 else None
        if kind == 0 and 'remove' in r:
            track.clear(*r['remove'])
        elif kind == 0 and r['kind'] == 'vide':
            samples, offsets = [], []
            for key, t, duration in r['samples']:
                time_, found = t + r['offset'], index.get(r['load'], {}).get(key)
                near = expected.get(r['load'])
                pts = None if not found else min(found, key=lambda x: abs(time_ - x - near)) if near is not None and len(found) > 1 else found[-1]
                if pts is not None:
                    offsets.append(time_ - pts)
                samples.append([time_, duration, pts])
            if offsets:
                expected[r['load']] = statistics.median(offsets)
            track.put(samples)
        elif kind == 1 and not r.get('paused'):
            # the newest SourceBuffer of the load: a player built again in the page has its own
            newest = max((sb for (load, sb), t in tracks.items() if load == r['load'] and t.items), default=None)
            if newest is not None and (pts := tracks[(r['load'], newest)].at(r['shown'])) is not None:
                out.append((r.get('at') or wall, pts, r['load']))
    return sorted(out)


def flows(folder):
    """[(wall ms fetched, first PTS, last PTS, flow)] of every segment the player got"""
    from time_order_probe import segments
    took = [r for r in content.rows(f'{folder}/av_notes.jsonl') if r['kind'] == 'took']
    if took:  # --turns: as the worker saw the player ask for it
        last = {}
        for r in sorted(took, key=lambda r: r['wall']):
            last.setdefault(r['url'], []).append((r['wall'], 'page' if r['flow'] == 'purple' else r['flow']))
        return [(r['wall'], r['video'][0][1] / 90000, max(x[1] for x in r['video']) / 90000, next((f for w, f in reversed(last.get(r['url'], [])) if w <= r['wall'] + 50), '?'))
                for r in content.rows(f'{folder}/av_ts.jsonl') if r['video']]
    used = [(e['at'], f"{e['playerType']} {e.get('quality')}") for e in content.rows(f'{folder}/events.jsonl') if e['type'] == 'backupUsed']
    walls, flow = [u[0] for u in used], {}
    for r in sorted(content.rows(f'{folder}/playlists.jsonl'), key=lambda r: r['wall']):
        if '#EXTINF' not in r['text']:
            continue
        i = bisect.bisect_right(walls, r['wall'] + 5) - 1
        name = used[i][1] if i >= 0 and r['wall'] - walls[i] <= 80 else 'archive' if '#EXT-X-TWITCH-LIVE-SEQUENCE' not in r['text'] else 'page'
        for uri, *_ in segments(r['text']):
            flow.setdefault(uri, name)
    return [(r['wall'], r['video'][0][1] / 90000, max(x[1] for x in r['video']) / 90000, flow.get(r['url'], '?')) for r in content.rows(f'{folder}/av_ts.jsonl') if r['video']]


def report(folder, every=False):
    name = os.path.basename(folder.rstrip('/'))
    got = [r for r in readings(folder) if r[3] >= 0.5]
    if not got:
        print(f'===== {name}: no sound found in the reference')
        return
    pieces = flows(folder)
    marks = [(r['wall'], f"midroll {r['k'] + 1}") for r in content.rows(f'{folder}/av_notes.jsonl') if r['kind'] == 'midroll']
    restarts = [(e['at'], e['type']) for e in content.rows(f'{folder}/events.jsonl') if e.get('type') in content.RESTARTS]
    first = marks[0][0] if marks else float('inf')
    before = [p - s for w, p, s, *_ in got if w < first + 3000]
    zero = statistics.median(before[len(before) // 3:] or before)
    print(f'===== {name}: {len(got)} readings, fit {statistics.median(r[3] for r in got):.2f} (median); picture minus sound before the first midroll {zero:+.3f} s, taken as 0')

    def flow_of(wall, pts):
        # a segment plays while it downloads (low latency): it is noted when its download ends, up to 2.5 s later
        inside = [x for x in pieces if x[0] <= wall + 2500 and x[1] - 0.02 <= pts <= x[2] + 0.05]
        return inside[-1][3] if inside else None
    runs = []
    for wall, picture, sound, fit, load in got:
        flow, gap = flow_of(wall, picture) or (runs[-1]['key'][0] if runs else 'page'), picture - sound - zero
        turn = sum(w <= wall for w, _ in restarts)
        if not runs or runs[-1]['key'] != (flow, turn, load):
            runs.append({'key': (flow, turn, load), 'from': wall, 'gaps': []})
        runs[-1]['gaps'].append(gap)
        runs[-1]['to'] = wall
        if every:
            print(f'    {content.clock(wall)} {flow:32} {gap:+.3f} fit {fit:.2f}')
    lines = [(w, f'-- {t}') for w, t in marks] + [(w, f'-- Purple restarts the player ({t})') for w, t in restarts]
    for r in runs:
        g = r['gaps']
        lines.append((r['from'], f"   {r['key'][0]:32} {(r['to'] - r['from']) / 1000:5.1f} s  gap {statistics.median(g):+.3f} s (from {min(g):+.3f} to {max(g):+.3f}, {len(g)} readings)"))
    for w, text in sorted(lines):
        print(f'    {content.clock(w)} {text}')
    apart = [abs(p - s - zero) for w, p, s, *_ in got if w >= first]
    if apart:
        print(f'  after the first midroll: over 0.1 s apart in {100 * sum(a > 0.1 for a in apart) / len(apart):.1f} % of {len(apart)} readings, over 0.3 s in {100 * sum(a > 0.3 for a in apart) / len(apart):.1f} %')


def main():
    if len(sys.argv) > 1 and sys.argv[1] == 'run':
        return run(sys.argv[2:])
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='command', required=True)
    sub.add_parser('run', help='the options of av_content_probe.py run')
    r = sub.add_parser('report')
    r.add_argument('folders', nargs='+')
    r.add_argument('--every-reading', action='store_true')
    args = ap.parse_args()
    for folder in args.folders:
        report(folder, args.every_reading)


if __name__ == '__main__':
    sys.exit(main())
