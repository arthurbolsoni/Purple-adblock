"""Which moment of the stream the sound and the picture play together, read from the media itself (T-876, 2026-12-26).

    python docs/findings/probes/av_content_probe.py channels [--count N]            # live TS channels, 1080p60 H.264
    python docs/findings/probes/av_content_probe.py types <channel> [--types a,b]  # the same segment from each backup type
    python docs/findings/probes/av_content_probe.py run <session> --channel /name --arm home|other|flows|real [--minutes N]
                                                    [--browser firefox|brave] [--every S] [--ad S] [--hop S]
                                                    [--setting KEY=JSON ...] [--build DIR]
    python docs/findings/probes/av_content_probe.py report <session folder> ... [--all] [--brief]

The buffered ends of the two SourceBuffers (av_buffer_probe.py, the log's `avsync`) can agree while the player put the
sound and the picture of different moments side by side. `run` is e2e/soak.py on Firefox (PURPLE_FIREFOX) with two more
scripts:

- in the player's worker, every TS segment the network gives is parsed: the PTS of each audio frame and of each picture,
  with a hash of its first bytes (the raw AAC frame; the first slice of the picture);
- in the page, every append to a SourceBuffer is parsed (fMP4): the time of each sample on the media timeline, with the
  same hash; and twice a second the <video>'s currentTime and the media time of the frame it shows
  (requestVideoFrameCallback).

`report` joins them: at each reading, the PTS of the picture shown minus the PTS of the sound at currentTime. Above 0
the picture is ahead of the sound, below 0 behind it.

Arms. `real`: the channel as it comes, only Twitch's own breaks. `home` and `other`: a stitched midroll every --every s
written into the page's own playlists before Purple reads them, in Twitch's shape (B-034, B-054, B-060, B-066): announced
past the prefetch lines, then --ad seconds of ad segments in place of the live ones and one of 0.2 s, so the page numbers
the stream one further ahead after it; the live marker, and the block held HOLD s in front of the live segments. The
backups follow the two breaks of the viewer's log of #114, one after the other (SHAPES): in the first `site` is clean for
3.3 s, then has ads, and the arm's type is clean to the end; in the second every full-quality type has ads,
`picture-by-picture` is clean, and the arm's type comes clean after 8 s. The arm's type: `channel_home_live` and
`dashboard` (F-43) in `home`; `popout` in `other`, run with homeBackups off. The media is Twitch's in every arm.

With --hop S, --channel takes a list: the channels in turn, each left S seconds after its last break. --cut 0.3,0.7 ends one
segment every --cut-every s early, with that share of its bytes. --moz-log keeps Firefox's own log (its audio output:
AudioSink:5,AudioSinkWrapper:5). Two sessions at once at 1080p60 are enough for 16 cores next to other work: nine starved the
decoder, and the frame shown ran up to 1 s from currentTime.
"""
import argparse
import asyncio
import bisect
import collections
import datetime
import json
import os
import random
import statistics
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', '..', '..', 'e2e'))
sys.path.insert(0, HERE)

WARM_UP = 25   # seconds from the launch to the first written midroll
HOLD = 24      # seconds the ad block stays after the live marker (B-066: 14 to 38)
FULL = {'home': ['channel_home_live', 'dashboard'], 'other': ['popout'], 'flows': ['channel_home_live', 'dashboard']}


def shapes(arm):
    """per break shape, type -> [[seconds since the break's first backup read, 'clean' | 'ads'], ...]; other types: ads"""
    first = {'site': [[3.3, 'clean'], [1e9, 'ads']], **{t: [[1e9, 'clean']] for t in FULL[arm]}}
    if arm == 'flows':
        # every break through three other flows of the stream: another session, the 360p rendition, another session
        return [{'site': [[3, 'clean'], [1e9, 'ads']], 'picture-by-picture': [[1e9, 'clean']], **{t: [[9, 'ads'], [1e9, 'clean']] for t in FULL[arm]}}]
    second = {'picture-by-picture': [[1e9, 'clean']], **{t: [[8, 'ads'], [1e9, 'clean']] for t in FULL[arm]}}
    return [first, second]


# before e2e/worker-logger.js in the worker: the segments' PTS index and the written midrolls
WORKER_FRONT = r"""(() => {
  if (self.__av) return;
  const plan = __PLAN__;
  const av = (self.__av = { playerUrls: new Set(), types: new Map(), windows: [], cuts: 0, flows: new Map(), native: null });
  const bus = new BroadcastChannel("purple-av");
  const post = (kind, data) => {
    try { bus.postMessage(Object.assign({ kind, wall: Date.now() }, data)); } catch (e) {}
  };
  av.post = post;
  const parseUrl = (input) => { try { return new URL(String((input && input.url) || input)); } catch (e) { return null; } };
  const short = (input) => { const u = parseUrl(input); return u ? u.host + u.pathname : ""; };
  av.short = short;
  const hash = (b, start, end) => {
    let h = 0x811c9dc5;
    for (let i = start; i < end; i++) h = Math.imul(h ^ b[i], 0x01000193);
    return (h >>> 0).toString(36);
  };

  // ---- the PTS of every picture and audio frame of a TS segment
  const KEY = 40;
  const pictureKey = (b) => {
    // the first slice NAL (types 1 and 5) of an Annex B access unit: its first KEY bytes after the header
    for (let i = 0; i + 4 < b.length; i++) {
      if (b[i] !== 0 || b[i + 1] !== 0 || b[i + 2] !== 1) continue;
      const type = b[i + 3] & 31;
      if (type === 1 || type === 5) {
        const from = i + 4;
        let end = Math.min(b.length, from + KEY);
        for (let j = from; j + 2 < end; j++) if (b[j] === 0 && b[j + 1] === 0 && b[j + 2] <= 1) { end = j; break; }
        return hash(b, from, end);
      }
      i += 3;
    }
    return null;
  };
  const join = (parts, limit) => {
    let size = 0;
    for (const p of parts) { size += p.length; if (size >= limit) break; }
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { if (at >= size) break; out.set(p, at); at += p.length; }
    return out;
  };
  const readPts = (b, p) => ((b[p] >> 1) & 7) * 1073741824 + (b[p + 1] << 22) + ((b[p + 2] >> 1) << 15) + (b[p + 3] << 7) + (b[p + 4] >> 1);
  const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const indexTs = (buffer) => {
    const b = new Uint8Array(buffer);
    let pmt = -1, vpid = -1, apid = -1, unit = null;
    const video = [], audioParts = [], audioPts = [];
    let audioSize = 0;
    const flush = () => {
      if (!unit) return;
      const key = pictureKey(join(unit.parts, 16384)) || pictureKey(join(unit.parts, Infinity));
      if (key && unit.pts != null) video.push([key, unit.pts]);
      unit = null;
    };
    for (let i = 0; i + 188 <= b.length; i += 188) {
      if (b[i] !== 0x47) return null;
      const start = b[i + 1] & 0x40, pid = ((b[i + 1] & 31) << 8) | b[i + 2], control = (b[i + 3] >> 4) & 3;
      let p = i + 4;
      if (control & 2) p += 1 + b[p];
      if (!(control & 1) || p >= i + 188) continue;
      if (pid === 0 && start) {
        p += b[p] + 1;
        const end = p + 3 + (((b[p + 1] & 15) << 8) | b[p + 2]) - 4;
        for (let q = p + 8; q + 4 <= end; q += 4) if ((b[q] << 8) | b[q + 1]) { pmt = ((b[q + 2] & 31) << 8) | b[q + 3]; break; }
      } else if (pid === pmt && start) {
        p += b[p] + 1;
        const end = p + 3 + (((b[p + 1] & 15) << 8) | b[p + 2]) - 4;
        for (let q = p + 12 + (((b[p + 10] & 15) << 8) | b[p + 11]); q + 5 <= end; q += 5 + (((b[q + 3] & 15) << 8) | b[q + 4])) {
          const of = ((b[q + 1] & 31) << 8) | b[q + 2];
          if (b[q] === 0x1b && vpid < 0) vpid = of;
          else if (b[q] === 0x0f && apid < 0) apid = of;
        }
      } else if (pid === vpid || pid === apid) {
        let pts = null;
        if (start) {
          if (b[p + 7] & 0x80) pts = readPts(b, p + 9);
          p += 9 + b[p + 8];
        }
        const part = b.subarray(p, i + 188);
        if (pid === vpid) {
          if (start) { flush(); unit = { pts, parts: [] }; }
          if (unit) unit.parts.push(part);
        } else {
          if (start && pts != null) audioPts.push([audioSize, pts]);
          audioParts.push(part);
          audioSize += part.length;
        }
      }
    }
    flush();
    // ADTS frames over the whole segment: the first one that starts in a PES has its PTS, the next ones 1024 samples each
    const es = join(audioParts, Infinity), audio = [];
    let at = 0, pes = -1, frame = 0;
    while (at + 7 < es.length) {
      if (es[at] !== 0xff || (es[at + 1] & 0xf0) !== 0xf0) { at++; continue; }
      const length = ((es[at + 3] & 3) << 11) | (es[at + 4] << 3) | (es[at + 5] >> 5), header = es[at + 1] & 1 ? 7 : 9;
      if (length <= header || at + length > es.length) break;
      let next = pes;
      while (next + 1 < audioPts.length && audioPts[next + 1][0] <= at) next++;
      if (next !== pes) { pes = next; frame = 0; }
      const rate = RATES[(es[at + 2] >> 2) & 15] || 48000;
      if (pes >= 0) audio.push([hash(es, at + header, Math.min(at + length, at + header + KEY)), Math.round(audioPts[pes][1] + (frame * 1024 * 90000) / rate)]);
      frame++;
      at += length;
    }
    return { video, audio };
  };

  // ---- the written midrolls
  const parse = (body) => {
    const out = { head: [], segments: [], prefetch: [], rest: [], sequence: null, live: null };
    let block = [], started = false, time = null, duration = 0;
    for (const raw of body.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      if (!started && (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:") || line.startsWith("#EXTINF:") || line === "#EXT-X-DISCONTINUITY")) started = true;
      if (!started) {
        if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) out.sequence = Number(line.split(":")[1]);
        if (line.startsWith("#EXT-X-TWITCH-LIVE-SEQUENCE:")) out.live = Number(line.split(":")[1]);
        out.head.push(line);
        continue;
      }
      if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) { out.prefetch.push(line); continue; }
      if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) time = Date.parse(line.slice(25));
      if (line.startsWith("#EXTINF:")) duration = parseFloat(line.slice(8));
      block.push(line);
      if (!line.startsWith("#")) {
        out.segments.push({ lines: block, time, duration });
        time = time == null ? null : time + duration * 1000;
        block = [];
      }
    }
    out.rest = block;
    return out;
  };
  const iso = (ms) => new Date(ms).toISOString();
  const head = (p, sequence, live) => p.head.flatMap((line) => {
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) return ["#EXT-X-MEDIA-SEQUENCE:" + sequence];
    if (line.startsWith("#EXT-X-TWITCH-LIVE-SEQUENCE:")) return live == null ? [] : ["#EXT-X-TWITCH-LIVE-SEQUENCE:" + live];
    return [line];
  });
  const adUri = (w, i) => "https://ad.j.cloudfront.hls.ttvnw.net/v1/segment/written-" + w.k + "-" + i + ".ts";
  const marker = (w, seconds) => [
    '#EXT-X-DATERANGE:ID="stitched-ad-' + w.k + '",CLASS="twitch-stitched-ad",START-DATE="' + iso(w.time) + '",DURATION=' + seconds.toFixed(3) +
      ',X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-FILLED-DURATION="' + Math.round(seconds) + '",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
    '#EXT-X-DATERANGE:ID="source-ad-' + w.k + '",CLASS="twitch-stream-source",START-DATE="' + iso(w.time) + '",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="Amazon|written"',
  ];
  const page = (body) => {
    const now = Date.now(), p = parse(body);
    if (p.live == null || p.sequence == null || !p.segments.length) return body;
    const real = /CLASS="twitch-stitched|,Amazon\|/.test(body);
    if (!real) av.raw = { text: body, at: now };
    const last = p.live + p.segments.length - 1, listed = last + p.prefetch.length;
    let w = av.windows[av.windows.length - 1];
    const since = now - plan.start, k = Math.floor(since / (plan.every * 1000));
    if (since >= 0 && !real && since % (plan.every * 1000) < 6000 && (!w || w.k < k)) {
      const d = p.segments[p.segments.length - 1], newest = d.time + d.duration * 1000;
      const count = Math.max(1, Math.ceil(plan.ad / (d.duration || 2)));
      w = { k, from: listed + 1, to: listed + 1 + count, count, each: d.duration || 2, time: newest + p.prefetch.length * d.duration * 1000,
        base: p.sequence - p.live, shift: w ? w.shift + 1 : 0, polled: now, ended: null, shape: k % plan.shapes.length };
      av.windows.push(w);
      post("midroll", { k, shape: w.shape, from: w.from, to: w.to, shift: w.shift, each: w.each });
    }
    if (!w || real) return w ? body.replace(/#EXT-X-MEDIA-SEQUENCE:\d+/, "#EXT-X-MEDIA-SEQUENCE:" + (p.sequence + w.shift + 1)) : body;
    const live = (l) => p.segments[l - p.live];
    if (last >= w.to && w.ended == null) { w.ended = now; post("midroll end", { k: w.k, seconds: (now - w.polled) / 1000 }); }
    // the block dropped: the live window, numbered one further ahead than before the break
    if (w.ended != null && now - w.ended > plan.hold * 1000)
      return [...head(p, p.sequence + w.shift + 1, p.live), ...p.segments.flatMap((s) => s.lines), ...p.rest, ...p.prefetch, ""].join("\n");
    const number = (l) => l + w.base + w.shift;
    if (last < w.from) {
      // announced: the live prefetch lines, the ad's markers, one prefetch line per ad segment already ahead (one at least)
      const ahead = Math.max(1, listed - w.from + 1), liveAhead = p.prefetch.slice(0, Math.max(0, w.from - 1 - last));
      return [...head(p, p.sequence + w.shift, p.live), ...p.segments.flatMap((s) => s.lines), ...p.rest, ...liveAhead, ...marker(w, w.count * w.each + 0.2),
        "#EXT-X-DISCONTINUITY", ...Array.from({ length: ahead }, (_, i) => "#EXT-X-TWITCH-PREFETCH:" + adUri(w, i)), ""].join("\n");
    }
    const out = [], before = p.segments.filter((_, i) => p.live + i < w.from);
    out.push(...head(p, before.length ? p.sequence + w.shift : number(w.from), before.length ? p.live : null), ...before.flatMap((s) => s.lines));
    out.push(...marker(w, w.count * w.each + 0.2), "#EXT-X-DISCONTINUITY");
    const ads = Math.min(w.count, last - w.from + 1);
    for (let i = 0; i < ads; i++) out.push("#EXT-X-PROGRAM-DATE-TIME:" + iso(w.time + i * w.each * 1000), "#EXTINF:" + w.each.toFixed(3) + ",Amazon|written", adUri(w, i));
    if (last >= w.to) {
      const end = w.time + w.count * w.each * 1000, first = live(w.to);
      out.push("#EXT-X-PROGRAM-DATE-TIME:" + iso(end), "#EXTINF:0.200,Amazon|written", adUri(w, w.count));
      out.push('#EXT-X-DATERANGE:ID="source-live-' + w.k + '",CLASS="twitch-stream-source",START-DATE="' + iso(first && first.time != null ? Math.max(first.time, w.time + 1) : end) + '",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"');
      out.push("#EXT-X-DISCONTINUITY", "#EXT-X-TWITCH-LIVE-SEQUENCE:" + Math.max(w.to, p.live));
      out.push(...p.segments.filter((_, i) => p.live + i >= w.to).flatMap((s) => s.lines), ...p.rest, ...p.prefetch);
    }
    return [...out, ""].join("\n");
  };
  const lastAsAd = (body) => {
    const at = body.lastIndexOf("#EXTINF:");
    return at < 0 ? body : body.slice(0, at) + body.slice(at).replace(/^(#EXTINF:[^,\n]*,).*$/m, (line, start) => start + "Amazon|written");
  };
  const seen = new Set();
  const backup = (url, body) => {
    const w = av.windows[av.windows.length - 1], type = av.types.get(url);
    if (!w || w.ended != null || !type || !body.includes("#EXTINF")) return body;
    if (w.asked == null) w.asked = Date.now();
    const since = (Date.now() - w.asked) / 1000;
    const rule = plan.shapes[w.shape][type] || [[1e9, "ads"]];
    const state = rule.find(([until]) => since < until)[1];
    const mark = w.k + type + state;
    if (!seen.has(mark)) { seen.add(mark); post("backup", { k: w.k, type, state, since }); }
    if (state === "ads") return lastAsAd(body);
    // a session of its own can have Twitch's own ads a few seconds after its first read (B-061); the viewer's types did
    // not. Every type lists the same files under the same live numbers (`types`), so the page's playlist stands in
    if (!/CLASS="twitch-stitched|,Amazon\|/.test(body)) return body;
    const raw = av.raw && Date.now() - av.raw.at < 4000 ? av.raw.text : null;
    post("own ads", { k: w.k, type, stands: !!raw });
    return raw || body;
  };

  // --turns: the playlist of another flow of the stream than `not`, at random among four: two sessions at the page's
  // quality and two lower qualities; `shift`: what TURN_SHIFTS adds to its numbers (`own`), 0 with `aligned`
  const TURN_SHIFTS = [0, 1, 2, 3];
  av.other = async (full, not) => {
    const all = [...av.flows.values()], pick = (types, name) => all.find((f) => types.includes(f.type) && f.name.startsWith(name));
    const flows = [pick(["site"], full), pick(["picture-by-picture", "picture-by-picture@android"], "360p"), pick(["channel_home_live", "dashboard", "popout"], full), pick(["site"], "480p")]
      .map((f, i) => f && { url: f.url, shift: plan.turns === "own" ? TURN_SHIFTS[i] : 0, label: f.type + " " + f.name }).filter((f) => f && f.label !== not);
    while (flows.length) {
      const [f] = flows.splice(Math.floor(Math.random() * flows.length), 1);
      const text = await Promise.race([av.native(f.url).then((r) => (r.ok ? r.text() : ""), () => ""), new Promise((resolve) => setTimeout(() => resolve(""), 700))]);
      if (/#EXT-X-TWITCH-LIVE-SEQUENCE:\d+/.test(text) && !/,Amazon\||CLASS="twitch-stitched/.test(text)) return { ...f, text };
      post("turn not used", { flow: f.label, bytes: text.length });
    }
    return null;
  };
  av.fullName = (url) => { const own = [...av.flows.values()].find((f) => short(f.url) === url); return own ? own.name : "720p60"; };
  // --under: the swap in what Purple reads: a clean backup's playlist is another flow's, whatever type Purple asked
  const under = async (body) => {
    const w = av.windows[av.windows.length - 1];
    if (!plan.under || !w || w.ended != null || !body.includes("#EXTINF") || /,Amazon\||CLASS="twitch-stitched/.test(body)) return body;
    const other = await av.other(av.fullName([...av.playerUrls].pop()), av.hadFlow);
    if (!other) return body;
    av.underFlow = { label: other.label, at: Date.now() };
    return other.text.replace(/#EXT-X-MEDIA-SEQUENCE:(\d+)/, (_, n) => "#EXT-X-MEDIA-SEQUENCE:" + (Number(n) + other.shift));
  };

  const native = self.fetch;
  av.native = (url) => native.call(self, url);
  self.fetch = function (input, init) {
    const url = short(input);
    return native.apply(self, arguments).then((r) => {
      if (!r || !r.ok) return r;
      if (url.startsWith("usher.ttvnw.net/")) {
        return r.clone().text().then((body) => {
          try {
            const token = JSON.parse(parseUrl(input).searchParams.get("token") || "null") || {};
            if (!token.player_type) return r;
            const type = token.player_type + (token.platform === "android" && token.player_type !== "autoplay" ? "@android" : "");
            let name = "";
            for (const line of body.split("\n")) {
              if (line.startsWith("#EXT-X-STREAM-INF:")) name = (/IVS-NAME="([^"]+)"/.exec(line) || [])[1] || "";
              if (!line.trim() || line.startsWith("#")) continue;
              av.types.set(short(line.trim()), type);
              av.flows.set(type + " " + name, { type, name, url: line.trim() });
            }
            post("master", { type });
          } catch (e) {}
          return r;
        }, () => r);
      }
      if (/\.ts$/.test(url) && plan.cut && Date.now() >= plan.cut.start + av.cuts * plan.cut.every * 1000 && av.cuts < plan.cut.parts.length) {
        // --cut: this segment ends early, as a download that stopped half way
        const part = plan.cut.parts[av.cuts++];
        return r.arrayBuffer().then((data) => {
          const kept = data.slice(0, Math.floor((data.byteLength * part) / 188) * 188), index = indexTs(kept);
          post("cut", { part, bytes: kept.byteLength, of: data.byteLength });
          if (index) post("ts", { url, video: index.video, audio: index.audio });
          return new Response(kept, { status: r.status, statusText: r.statusText, headers: r.headers });
        });
      }
      if (/\.ts$/.test(url)) {
        r.clone().arrayBuffer().then((data) => {
          const index = indexTs(data);
          if (index) post("ts", { url, video: index.video, audio: index.audio });
        }).catch(() => {});
        return r;
      }
      if (plan.start && url.endsWith(".m3u8")) {
        return r.text().then(async (body) => {
          let edited = body;
          try { edited = av.playerUrls.has(url) ? page(body) : await under(backup(url, body)); } catch (e) { post("edit failed", { error: String(e && e.stack).slice(0, 400) }); }
          return new Response(edited, { status: r.status, statusText: r.statusText, headers: r.headers });
        });
      }
      return r;
    });
  };
})();
"""

# after e2e/worker-logger.js and e2e/mse-hook.js: which playlists the player itself asks for (its fetch is Purple's hook
# once Purple set it; before that it is the network one, which Purple keeps for its own requests)
WORKER_BACK = r"""(() => {
  const av = self.__av, d = Object.getOwnPropertyDescriptor(self, "fetch");
  if (!av || !d || !d.get) return;
  let hooked = false, inner = null, outer = null, restarted = -1e9;
  const late = __LATE__, post = self.postMessage;
  // --mark playlist: an EXT-X-DISCONTINUITY where the stitch changes the numbers of the stream: before the segments the
  // player can take next (after the last full one it was given, up to the one after the last prefetch line)
  const mark = __MARK__;
  let given = null, marks = null;
  const marked = (body) => {
    if (!body.includes("#EXTINF")) return body;
    const lines = body.split("\n"), value = (name) => { const l = lines.find((x) => x.startsWith(name)); return l ? Number(l.slice(name.length)) : null; };
    const first = value("#EXT-X-MEDIA-SEQUENCE:"), live = value("#EXT-X-TWITCH-LIVE-SEQUENCE:");
    if (first == null) return body;
    const full = first + lines.filter((l) => l.startsWith("#EXTINF:")).length - 1, newest = full + lines.filter((l) => l.startsWith("#EXT-X-TWITCH-PREFETCH:")).length;
    const base = live == null ? null : first - live;
    if (given && base != null && given.base != null && base !== given.base) {
      marks = [given.full + 1, given.newest + 1];
      av.post("mark", { from: marks[0], to: marks[1], base, was: given.base });
    }
    given = { base: base == null ? given && given.base : base, full: Math.max(full, 0), newest };
    if (!marks) return body;
    if (first > marks[1]) { marks = null; return body; }
    const out = [];
    let block = null, number = first;
    const wanted = () => number >= marks[0] && number <= marks[1];
    for (const line of lines) {
      if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
        if (wanted() && out[out.length - 1] !== "#EXT-X-DISCONTINUITY") out.push("#EXT-X-DISCONTINUITY");
        out.push(line);
        number++;
        continue;
      }
      if (block == null && /^#(EXT-X-PROGRAM-DATE-TIME|EXTINF|EXT-X-DISCONTINUITY$)/.test(line)) block = [];
      if (block == null) { out.push(line); continue; }
      block.push(line);
      if (line && !line.startsWith("#")) {
        if (wanted() && !block.includes("#EXT-X-DISCONTINUITY")) out.push("#EXT-X-DISCONTINUITY");
        out.push(...block);
        block = null;
        number++;
      }
    }
    return [...out, ...(block || [])].join("\n");
  };
  // --turns: inside a written break each playlist comes from another flow of the stream than the last segment the player
  // downloaded, fetched here in place of Purple's; its numbers are Purple's (`aligned`) or moved by TURN_SHIFTS (`own`)
  const turns = __TURNS__, under = __UNDER__;
  // the segments a playlist lists, prefetch lines too: number, live number (null for an ad's), URL, first line of its block
  const listed = (body) => {
    const out = [];
    let number = null, live = null, block = null, ad = false;
    body.split("\n").forEach((line, at) => {
      if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) number = Number(line.split(":")[1]);
      else if (line.startsWith("#EXT-X-TWITCH-LIVE-SEQUENCE:")) live = Number(line.split(":")[1]);
      else if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
        const url = line.slice(23), own = live != null && !url.includes("/written-");
        out.push({ number: number++, live: own ? live++ : null, url: av.short(url), at });
      } else if (/^#(EXT-X-PROGRAM-DATE-TIME|EXTINF)/.test(line)) {
        if (block == null) block = at;
        if (line.startsWith("#EXTINF:")) ad = line.includes("Amazon|");
      } else if (line && !line.startsWith("#")) {
        out.push({ number: number++, live: ad || live == null ? null : live++, url: av.short(line), at: block == null ? at : block });
        block = null;
      }
    });
    return out;
  };
  // what the player downloaded last, and the last playlists it was given
  let had = null, lists = [];
  const taken = new Set();
  const downloaded = (url) => {
    for (const list of lists) {
      const hits = list.items.filter((x) => x.url === url), item = hits.find((x) => !had || x.number > had.number) || hits[0];
      if (!item) continue;
      const step = had && item.live != null && had.live != null ? item.live - had.live : null, marked = list.marks.has(item.number);
      if (marked) taken.add(item.number);
      av.post("took", { url, number: item.number, live: item.live, flow: list.flow, step, forward: had ? item.number - had.number : null, marked, turning: list.turning });
      had = { number: item.number, live: item.live, flow: list.flow };
      av.hadFlow = list.flow;
      return;
    }
    av.post("took unknown", { url });
  };
  // --mark download: before the first segment after the player's last one, when it is not the live segment after that
  // one; the marks before segments it has stay while they are listed
  const markedByDownload = (body) => {
    const items = listed(body), next = had && items.find((x) => x.number > had.number), wanted = new Set(taken);
    if (next && next.live != null && had.live != null && next.live !== had.live + 1) wanted.add(next.number);
    for (const n of taken) if (items.length && n < items[0].number) taken.delete(n);
    const lines = body.split("\n"), before = new Set(items.filter((x) => wanted.has(x.number) && lines[x.at - 1] !== "#EXT-X-DISCONTINUITY").map((x) => x.at));
    return before.size ? lines.flatMap((line, at) => (before.has(at) ? ["#EXT-X-DISCONTINUITY", line] : [line])).join("\n") : body;
  };
  const turned = async (body, url) => {
    const w = av.windows[av.windows.length - 1], first = /#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(body), live = /#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/.exec(body);
    if (!turns || !w || w.ended != null || !first || !live || /,Amazon\||CLASS="twitch-stitched/.test(body)) return { body, flow: "purple" };
    if (under) return { body, flow: av.underFlow && Date.now() - av.underFlow.at < 3000 ? av.underFlow.label : "purple", turning: true };
    const other = await av.other(av.fullName(url), had && had.flow);
    if (other) return { body: other.text.replace(/#EXT-X-MEDIA-SEQUENCE:\d+/, "#EXT-X-MEDIA-SEQUENCE:" + (Number(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/.exec(other.text)[1]) + Number(first[1]) - Number(live[1]) + other.shift)), flow: other.label, turning: true };
    return { body, flow: "purple" };
  };
  const stitched = async (body, url) => {
    if (!body.includes("#EXTINF")) return body;
    const { body: text, flow, turning } = await turned(body, url);
    const out = mark === "download" ? markedByDownload(text) : mark ? marked(text) : text;
    const lines = out.split("\n"), items = listed(out);
    lists = [{ items, flow, turning: !!turning, marks: new Set(items.filter((x) => lines[x.at - 1] === "#EXT-X-DISCONTINUITY").map((x) => x.number)) }, ...lists].slice(0, 6);
    return out;
  };
  self.postMessage = function (message) {
    if (message && message.type === "pause") { restarted = Date.now(); had = null; taken.clear(); }
    return post.apply(self, arguments);
  };
  Object.defineProperty(self, "fetch", {
    configurable: true,
    get() {
      const fn = d.get.call(self);
      if (!hooked) return fn;
      if (fn !== inner) {
        inner = fn;
        outer = function (input, init) {
          const url = av.short(input);
          if ((turns || mark) && url.endsWith(".ts")) downloaded(url);
          if (!url.endsWith(".m3u8")) return fn.apply(this, arguments);
          av.playerUrls.add(url);
          const answer = !mark && !turns ? fn.apply(this, arguments) : fn.apply(this, arguments).then((r) => !r || !r.ok ? r : r.text().then(async (body) => {
            let text = body;
            try { text = await stitched(body, url); } catch (e) { av.post("mark failed", { error: String(e).slice(0, 200) }); }
            return new Response(text, { status: r.status, statusText: r.statusText, headers: r.headers });
          }));
          return !late ? answer : answer.then((r) => {
            if (Date.now() - restarted > 60) return r;
            av.post("late", { ms: late });
            return new Promise((resolve) => setTimeout(() => resolve(r), late));
          });
        };
      }
      return outer;
    },
    set(value) { hooked = true; d.set.call(self, value); },
  });
})();
"""

# every append's samples on the media timeline, read where the player builds its MediaSource: the page on Firefox, its worker
# on Chromium (MediaSource.canConstructInDedicatedWorker), which posts them to the page
APPENDS = r"""(() => {
  const inPage = typeof document !== "undefined";
  if (self.__avAppends || (!inPage && !self.__av)) return;
  self.__avAppends = true;
  const give = inPage ? (entry) => window.__avPage.appends.push(entry) : (entry) => self.__av.post("append", { entry });
  if (typeof SourceBuffer === "undefined") return;
  const KEY = 40;
  const hash = (b, start, end) => {
    let h = 0x811c9dc5;
    for (let i = start; i < end; i++) h = Math.imul(h ^ b[i], 0x01000193);
    return (h >>> 0).toString(36);
  };
  const u32 = (b, p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
  const name = (b, p) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
  const boxes = (b, from, to) => {
    const list = [];
    for (let p = from; p + 8 <= to; ) {
      let size = u32(b, p), header = 8;
      if (size === 1) { size = u32(b, p + 8) * 4294967296 + u32(b, p + 12); header = 16; }
      if (size < header || p + size > to) break;
      list.push({ type: name(b, p + 4), start: p, body: p + header, end: p + size });
      p += size;
    }
    return list;
  };
  const child = (b, box, type) => boxes(b, box.body, box.end).find((x) => x.type === type);
  const state = new WeakMap();
  let ids = 0;
  const pictureKey = (b, from, to) => {
    for (let p = from; p + 5 <= to; ) {
      const size = u32(b, p), type = b[p + 4] & 31;
      if (type === 1 || type === 5) {
        let end = Math.min(p + 4 + size, p + 5 + KEY);
        for (let j = p + 5; j + 2 < end; j++) if (b[j] === 0 && b[j + 1] === 0 && b[j + 2] <= 1) { end = j; break; }
        return hash(b, p + 5, end);
      }
      p += 4 + size;
    }
    return null;
  };
  const note = (sb, data) => {
    let s = state.get(sb);
    if (!s) state.set(sb, (s = { id: ids++, tracks: new Map(), left: null }));
    let b = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (s.left) {
      const joined = new Uint8Array(s.left.length + b.length);
      joined.set(s.left);
      joined.set(b, s.left.length);
      b = joined;
    }
    const list = boxes(b, 0, b.length), end = list.length ? list[list.length - 1].end : 0;
    s.left = end < b.length ? b.slice(end) : null;
    for (const box of list) {
      if (box.type === "moov") {
        for (const trak of boxes(b, box.body, box.end).filter((x) => x.type === "trak")) {
          const tkhd = child(b, trak, "tkhd"), mdia = child(b, trak, "mdia"), mdhd = child(b, mdia, "mdhd"), hdlr = child(b, mdia, "hdlr");
          s.tracks.set(u32(b, tkhd.body + (b[tkhd.body] ? 20 : 12)), { scale: u32(b, mdhd.body + (b[mdhd.body] ? 20 : 12)), kind: name(b, hdlr.body + 8) });
        }
      }
      if (box.type !== "moof") continue;
      for (const traf of boxes(b, box.body, box.end).filter((x) => x.type === "traf")) {
        const tfhd = child(b, traf, "tfhd"), tfdt = child(b, traf, "tfdt");
        if (!tfhd || !tfdt) continue;
        const flags = u32(b, tfhd.body) & 0xffffff, track = s.tracks.get(u32(b, tfhd.body + 4)) || { scale: 90000, kind: "?" };
        let p = tfhd.body + 8, each = 0, bytes = 0;
        if (flags & 1) p += 8;
        if (flags & 2) p += 4;
        if (flags & 8) { each = u32(b, p); p += 4; }
        if (flags & 16) bytes = u32(b, p);
        let time = b[tfdt.body] ? u32(b, tfdt.body + 4) * 4294967296 + u32(b, tfdt.body + 8) : u32(b, tfdt.body + 4);
        const samples = [];
        for (const trun of boxes(b, traf.body, traf.end).filter((x) => x.type === "trun")) {
          const f = u32(b, trun.body) & 0xffffff, count = u32(b, trun.body + 4);
          let q = trun.body + 8, at = box.start;
          if (f & 1) { at += u32(b, q) | 0; q += 4; }
          if (f & 4) q += 4;
          for (let i = 0; i < count; i++) {
            const duration = f & 0x100 ? u32(b, (q += 4) - 4) : each, size = f & 0x200 ? u32(b, (q += 4) - 4) : bytes;
            if (f & 0x400) q += 4;
            const shift = f & 0x800 ? u32(b, (q += 4) - 4) | 0 : 0;
            const key = track.kind === "vide" ? pictureKey(b, at, at + size) : hash(b, at, Math.min(at + size, at + KEY));
            samples.push([key, Math.round(((time + shift) / track.scale) * 1e5) / 1e5, Math.round((duration / track.scale) * 1e5) / 1e5]);
            at += size;
            time += duration;
          }
        }
        if (samples.length) give({ wall: Date.now(), sb: s.id, kind: track.kind, offset: sb.timestampOffset, samples });
      }
    }
  };
  const native = SourceBuffer.prototype.appendBuffer;
  SourceBuffer.prototype.appendBuffer = function (data) {
    try { note(this, data); } catch (e) { give({ kind: "append not read", wall: Date.now(), error: String(e).slice(0, 200) }); }
    return native.apply(this, arguments);
  };
  const nativeRemove = SourceBuffer.prototype.remove;
  SourceBuffer.prototype.remove = function (start, end) {
    const s = state.get(this);
    if (s) give({ wall: Date.now(), sb: s.id, remove: [start, Number.isFinite(end) ? end : 1e12] });
    return nativeRemove.apply(this, arguments);
  };
})();
"""

# in the page: what the scripts above post, and the frame shown against currentTime
PAGE = r"""(() => {
  if (window.__avPage) return;
  const out = (window.__avPage = { appends: [], ts: [], notes: [], frames: [] });
  new BroadcastChannel("purple-av").onmessage = (e) => (e.data.kind === "append" ? out.appends.push(e.data.entry) : (e.data.kind === "ts" ? out.ts : out.notes).push(e.data));
  let watched = null, last = 0;
  const frame = (video) => (now, meta) => {
    if (video !== watched) return;
    if (now - last >= 240) {
      last = now;
      out.frames.push({ wall: Date.now(), time: video.currentTime, shown: meta.mediaTime, at: performance.timeOrigin + meta.expectedDisplayTime, rate: video.playbackRate, paused: video.paused });
    }
    video.requestVideoFrameCallback(frame(video));
  };
  setInterval(() => {
    const video = document.querySelector("video");
    // Firefox shuts its audio output down for a muted <video> and runs on the system clock: the sound stays on in the
    // page (the browser's own volume is 0, media.volume_scale)
    if (video && video.muted) { video.muted = false; out.notes.push({ kind: "unmuted", wall: Date.now() }); }
    if (!video || video === watched || !video.requestVideoFrameCallback) return;
    watched = video;
    video.requestVideoFrameCallback(frame(video));
  }, 500);
})();
"""

# --reload: the page builds its player again in the same document, as e2e/scenarios/l3_13.py does (its kinds)
RELOADER = r"""(() => {
  if (window.__avReload || location.pathname.length < 2) return;
  window.__avReload = true;
  setTimeout(() => {
    let result = null;
    try { result = __RELOAD__; } catch (e) { result = { ok: false, why: String(e) }; }
    window.__avPage.notes.push(Object.assign({ kind: "page reload", wall: Date.now() }, result));
  }, Math.max(0, __AT__ - Date.now()));
})();
"""

DRAIN_AV = """(() => { const a = window.__avPage; return a ? { appends: a.appends.splice(0), ts: a.ts.splice(0), notes: a.notes.splice(0), frames: a.frames.splice(0) } : null; })()"""


def stamp_name():
    return os.path.join(os.path.expanduser('~/purple-recordings'), f'{datetime.date.today().isoformat()}-t876')


def run(args):
    if args.browser == 'brave':
        # read by e2e/lib.py when it is imported
        os.environ.setdefault('PURPLE_BROWSER', '/opt/brave-bin/brave')
        if args.build:
            os.environ['PURPLE_EXTENSION_BUILD'] = os.path.abspath(args.build)
        os.environ.setdefault('PURPLE_EDGE_ARGS', '--autoplay-policy=no-user-gesture-required')
    import lib
    import soak

    plan = {'start': 0} if args.arm == 'real' else {'start': int((args.start or time.time() + WARM_UP) * 1000), 'every': args.every, 'ad': args.ad, 'hold': args.hold, 'shapes': shapes(args.arm), 'turns': args.turns, 'under': args.under}
    if args.cut:
        plan['cut'] = {'start': int((time.time() + WARM_UP) * 1000), 'every': args.cut_every, 'parts': [float(x) for x in args.cut.split(',')]}
    front = WORKER_FRONT.replace('__PLAN__', json.dumps(plan))
    worker = front + '\n' + lib._read('worker-logger.js') + '\n' + lib.MSE_HOOK + '\n' + WORKER_BACK.replace('__LATE__', str(args.late)).replace('__MARK__', json.dumps(args.mark)).replace('__TURNS__', json.dumps(args.turns)).replace('__UNDER__', json.dumps(args.under)) + '\n' + APPENDS
    lib.RECORDER = lib._read('recorder.js').replace('__WORKER_LOGGER__', json.dumps(worker)) + '\n' + lib.MSE_HOOK + '\n' + PAGE + '\n' + APPENDS

    if args.reload:
        from scenarios import l3_13
        kind, seconds = args.reload.split(':')
        lib.RECORDER += '\n' + RELOADER.replace('__RELOAD__', l3_13.RELOAD % json.dumps(l3_13.KINDS[kind][0])).replace('__AT__', str(plan['start'] + int(float(seconds) * 1000)))

    drain = soak.drain

    async def drain_with_media(session, recorder, watch, mode, **options):
        data = await drain(session, recorder, watch, mode, **options)
        media = await lib.read(session.tab, DRAIN_AV) or {}
        for key, entries in media.items():
            for entry in entries:
                recorder.write('av_' + key, {'load': watch.load, **entry})
        return data

    open_next = soak.open_next

    async def open_or_stop(*options, **named):
        watch = await open_next(*options, **named)
        if watch is None:
            raise RuntimeError('the channel did not open (offline, or behind the content gate logged out)')
        return watch

    soak.drain = drain_with_media
    soak.open_next = open_or_stop
    soak.DRAIN = 10
    settings = [('homeBackups', False)] if args.arm == 'other' else []
    settings += args.setting or []
    names = args.channel.split(',')
    argv = [args.session, '--mode', 'extension', '--debug', '--browser', 'firefox' if args.browser == 'firefox' else 'chromium', '--minutes', str(args.minutes),
            '--all-playlists', '--sound', '--out', args.out or stamp_name()]
    if args.hop:
        # the channels in turn, each left --hop seconds after its last break (or after it opened with none)
        turn = iter(names * 50)

        async def next_channel(session):
            return [next(turn) for _ in range(min(3, len(names)))]  # the first one that opens

        soak.directory = next_channel
        soak.open_next = open_next
        argv += ['--hop', str(args.hop), '--rotate', '0']
    else:
        argv += ['--channel', names[0], '--rotate', '0']
    if args.quality:
        argv += ['--quality', args.quality]
    for key, value in settings:
        argv += ['--setting', f'{key}={json.dumps(value)}']
    if args.build and args.browser == 'firefox':
        argv += ['--build', args.build]
    if args.moz_log:
        argv += ['--moz-log', args.moz_log]
    sys.argv = ['soak.py', *argv]
    return soak.main()


# ---- report

def rows(path):
    try:
        with open(path, encoding='utf-8') as f:
            return [json.loads(line) for line in f]
    except FileNotFoundError:
        return []


def clock(ms):
    return datetime.datetime.fromtimestamp(ms / 1000).strftime('%H:%M:%S.%f')[:12]


class Track:
    """what a SourceBuffer holds, in time order: [time on the media timeline, duration, PTS in seconds or None]"""

    def __init__(self):
        self.times, self.items = [], []

    def clear(self, start, end):
        a, b = bisect.bisect_left(self.times, start - 1e-4), bisect.bisect_left(self.times, end - 1e-4)
        del self.times[a:b], self.items[a:b]

    def put(self, samples):
        start, end = min(s[0] for s in samples), max(s[0] + s[1] for s in samples)
        self.clear(start, end)
        at = bisect.bisect_left(self.times, start)
        ordered = sorted(samples)
        self.times[at:at] = [s[0] for s in ordered]
        self.items[at:at] = ordered

    def at(self, time):
        i = bisect.bisect_right(self.times, time + 1e-4) - 1
        if i < 0:
            return None
        start, duration, pts = self.items[i]
        if time > start + max(duration, 0.05) + 0.1 or pts is None:
            return None
        return pts + (time - start)


def joined(folder):
    """readings per load: [(wall ms, currentTime, picture minus sound in s, frame shown minus currentTime)]"""
    index = {}
    for r in rows(f'{folder}/av_ts.jsonl'):
        keys = index.setdefault(r['load'], {'vide': {}, 'soun': {}})
        for kind, name in (('vide', 'video'), ('soun', 'audio')):
            for key, pts in r[name]:
                keys[kind].setdefault(key, []).append(pts / 90000)
    out, matched = {}, collections.Counter()
    loads = collections.defaultdict(list)
    for r in rows(f'{folder}/av_appends.jsonl'):
        loads[r['load']].append((r['wall'], 0, r))
    for r in rows(f'{folder}/av_frames.jsonl'):
        loads[r['load']].append((r['wall'], 1, r))
    for load, events in loads.items():
        keys = index.get(load, {'vide': {}, 'soun': {}})
        tracks, kinds, expected = {}, {}, {}
        readings = out.setdefault(load, [])
        for wall, order, r in sorted(events, key=lambda e: (e[0], e[1])):
            if order == 0:
                if 'remove' in r:
                    if r['sb'] in tracks:
                        tracks[r['sb']].clear(*r['remove'])
                    continue
                kind = r['kind']
                if kind not in ('vide', 'soun'):
                    continue
                kinds[r['sb']] = kind
                samples, offsets = [], []
                for key, t, duration in r['samples']:
                    time_ = t + r['offset']
                    found = keys[kind].get(key)
                    pts = None
                    if found:
                        near = expected.get(kind)
                        pts = min(found, key=lambda x: abs(time_ - x - near)) if near is not None and len(found) > 1 else found[-1]
                        offsets.append(time_ - pts)
                    matched[(kind, found is not None)] += 1
                    samples.append([time_, duration, pts])
                if offsets:
                    expected[kind] = statistics.median(offsets)
                tracks.setdefault(r['sb'], Track()).put(samples)
                continue
            sound = next((tracks[sb].at(r['time']) for sb, k in kinds.items() if k == 'soun' and sb == max(s for s in kinds if kinds[s] == 'soun')), None)
            picture = next((tracks[sb].at(r['shown']) for sb, k in kinds.items() if k == 'vide' and sb == max(s for s in kinds if kinds[s] == 'vide')), None)
            readings.append((wall, r['time'], None if sound is None or picture is None else picture - sound, r['shown'] - r['time'], r['paused']))
    return out, matched


RESTARTS = ('segmentRepeat', 'sequenceRestart', 'blankRestart', 'archiveRestart')


def ends(folder):
    """per load, [(wall ms, audio's buffered end minus the video's)] after every append, each end read at the range that
    holds the playhead, as the log's `avsync`"""
    kinds, events = {}, []
    for r in rows(f'{folder}/mse.jsonl'):
        key = (r.get('load'), r.get('sb'))
        if r['op'] == 'add':
            kinds[key] = 'both' if 'avc1' in r['type'] and 'mp4a' in r['type'] else 'audio' if 'mp4a' in r['type'] else 'video'
        elif r.get('ranges') is not None:
            events.append((r['wall'], r.get('load'), kinds.get(key), r['ranges']))
    frames = collections.defaultdict(list)
    for r in rows(f'{folder}/av_frames.jsonl'):
        frames[r['load']].append((r['wall'], r['time']))
    out, held = collections.defaultdict(list), {}
    for wall, load, kind, ranges in sorted(events, key=lambda e: e[0]):
        held[(load, kind)] = ranges
        i = bisect.bisect_right(frames[load], (wall, 1e12)) - 1
        a, v = held.get((load, 'audio')), held.get((load, 'video'))
        if i < 0 or not a or not v:
            continue
        time_ = frames[load][i][1]
        end = lambda ranges_: next((b for _, b in ranges_ if b >= time_ - 0.1), ranges_[-1][1])
        out[load].append((wall, end(a) - end(v)))
    return out


def restarts(folder, readings):
    """each of Purple's restarts: the picture against the sound from 1.5 s after it to 20 s after it (or the next one),
    and what the log's `avsync` reads 2 s after it"""
    at = [(r['at'], r['type'], r.get('count')) for r in rows(f'{folder}/events.jsonl') if r.get('type') in RESTARTS]
    gaps = ends(folder)
    apart = 0
    for i, (wall, kind, count) in enumerate(at):
        stop = min(wall + 20000, at[i + 1][0] if i + 1 < len(at) else 1e18)
        inside = [p[2] for points in readings.values() for p in points if p[2] is not None and wall + 1500 <= p[0] <= stop]
        log = [g for points in gaps.values() for w, g in points if w <= wall + 2000][-1:]
        median = statistics.median(inside) if inside else None
        apart += median is not None and abs(median) > 0.1
        print(f'    {clock(wall)} {kind} {count}: ' + (f'picture {median:+.3f} s from the sound (median of {len(inside)}, {min(inside):+.3f} to {max(inside):+.3f})' if inside else 'no reading')
              + (f'; avsync would read {log[0]:+.2f}' if log else ''))
    print(f'  {len(at)} restarts, the picture over 0.1 s from the sound after {apart}')


def report(folder, show_all=False, brief=False):
    print(f'===== {os.path.basename(folder.rstrip("/"))}')
    readings, matched = joined(folder)
    for kind, name in (('vide', 'pictures'), ('soun', 'audio frames')):
        yes, no = matched[(kind, True)], matched[(kind, False)]
        print(f'  {name}: {yes} of {yes + no} appended found in the TS segments')
    marks = [(r['wall'], r['kind'] + ' ' + ' '.join(f'{k}={v}' for k, v in r.items() if k not in ('kind', 'wall', 'load')))
             for r in rows(f'{folder}/av_notes.jsonl') if r['kind'] not in ('master',)]
    for r in rows(f'{folder}/events.jsonl'):
        if r.get('type') in ('segmentRepeat', 'sequenceRestart', 'blankRestart', 'archiveRestart', 'earlyRelease', 'earlyReload', 'channelLoaded', 'backupBehind'):
            marks.append((r.get('at') or 0, 'purple ' + r['type'] + ''.join(f' {k}={r[k]}' for k in ('playerType', 'count') if r.get(k) is not None)))
    for r in rows(f'{folder}/transitions.jsonl'):
        if r['key'] in ('videoSound', 'playerError') and r.get('value'):
            marks.append((r['wall'], f"page {r['key']} {r['value']}"))
    previous = None
    for r in rows(f'{folder}/events.jsonl'):
        if r.get('type') == 'backupUsed' and (r.get('playerType'), r.get('quality')) != previous:
            previous = (r.get('playerType'), r.get('quality'))
            marks.append((r.get('at') or 0, f'purple serves {previous[0]} {previous[1]}'))
        elif r.get('type') in ('earlyRelease', 'channelLoaded'):
            previous = None
    marks.sort()
    for load, points in readings.items():
        good = [p for p in points if p[2] is not None]
        print(f'  load {load}: {len(points)} readings, {len(good)} with both tracks')
        if not good:
            continue
        values = sorted(abs(p[2]) for p in good)
        print(f'  picture against sound: median {statistics.median(p[2] for p in good):+.3f} s, |max| {values[-1]:.3f} s, over 0.1 s in {sum(v > 0.1 for v in values)} readings'
              f'; frame shown against currentTime: |max| {max(abs(p[3]) for p in good):.3f} s')
        lines = [(w, 0, text) for w, text in marks]
        run_ = None
        for wall, now, gap, shown, paused in good:
            level = round(gap, 1)
            if run_ is None or abs(gap - run_[1]) > 0.06 or show_all:
                if run_ is None or show_all or abs(gap) > 0.06 or abs(run_[1]) > 0.06:
                    lines.append((wall, 1, f'at {now:8.2f} s picture {gap:+.3f} s from the sound (shown {shown:+.3f})'))
                run_ = (level, gap)
        for wall, _, text in sorted(lines) if not brief else []:
            print(f'    {clock(wall)} {text}')
    restarts(folder, readings)


# ---- channels

def gql(query):
    from free_stream_probe import WEB_CID
    request = urllib.request.Request('https://gql.twitch.tv/gql', data=json.dumps({'query': query}).encode(),
                                     headers={'Client-ID': WEB_CID, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read())


def get(url):
    with urllib.request.urlopen(url, timeout=20) as response:
        return response.read()


def master(login, player_type='site', platform='web'):
    """a new token's master: [(quality line, playlist URL)], the source first"""
    token = gql(f'query {{ streamPlaybackAccessToken(channelName: {json.dumps(login)}, params: {{platform: "{platform}", playerBackend: "mediaplayer", '
                f'playerType: "{player_type}"}}) {{ value signature }} }}')['data']['streamPlaybackAccessToken']
    query = urllib.parse.urlencode({'allow_source': 'true', 'allow_audio_only': 'true', 'fast_bread': 'true', 'player_backend': 'mediaplayer',
                                    'playlist_include_framerate': 'true', 'reassignments_supported': 'true', 'transcode_mode': 'cbr_v1', 'supported_codecs': 'avc1',
                                    'platform': platform, 'p': random.randint(1, 10**7), 'sig': token['signature'], 'token': token['value']})
    lines = get(f'https://usher.ttvnw.net/api/channel/hls/{login}.m3u8?{query}').decode().split('\n')
    return [(line, lines[i + 1]) for i, line in enumerate(lines) if line.startswith('#EXT-X-STREAM-INF')]


# ---- the same segment from each backup type

def types(login, names, polls=4):
    """each type's source playlist read at the same moments: its numbering, date-times, prefetch lines and ads against
    the first type's; then the segments with one live number, compared byte by byte"""
    import hashlib
    from concurrent.futures import ThreadPoolExecutor
    pool = ThreadPoolExecutor(len(names))

    def safe(call):
        def run_(x):
            try:
                return call(x)
            except Exception as error:
                return str(error)[:100]
        return run_

    masters = dict(zip(names, pool.map(safe(lambda n: master(login, *n.split('@'))), names)))
    urls = {n: m[0][1] for n, m in masters.items() if isinstance(m, list) and m}
    for n in names:
        print(f'  {n:20}', masters[n] if n not in urls else ' '.join(x.split('RESOLUTION=')[-1].split(',')[0] for x, _ in masters[n]))
    kept = {n: {} for n in urls}
    for poll in range(polls):
        texts = dict(zip(urls, pool.map(safe(lambda n: get(urls[n]).decode()), urls)))
        first = None
        for n, text in texts.items():
            if '#EXTINF' not in text:
                print(f'    poll {poll} {n:20} {text}')
                continue
            lines = text.split('\n')
            tag = lambda name: next((int(x.split(':')[1]) for x in lines if x.startswith(name)), None)
            sequence, live = tag('#EXT-X-MEDIA-SEQUENCE'), tag('#EXT-X-TWITCH-LIVE-SEQUENCE')
            count, prefetch, ads = sum(x.startswith('#EXTINF') for x in lines), sum(x.startswith('#EXT-X-TWITCH-PREFETCH') for x in lines), text.count(',Amazon|')
            index, date = 0, None
            for x in lines:
                if x.startswith('#EXT-X-PROGRAM-DATE-TIME:'):
                    date = datetime.datetime.fromisoformat(x.split(':', 1)[1].strip().replace('Z', '+00:00')).timestamp()
                elif x and not x.startswith('#'):
                    if live is not None and not ads:
                        kept[n][live + index] = (x, date)
                    index += 1
            newest = None if live is None else live + count - 1
            if first is None:
                first = newest
            print(f'    poll {poll} {n:20} seq {sequence} live {live} segments {count} prefetch {prefetch} ads {ads} newest live {newest} ({"" if newest is None or first is None else f"{newest - first:+d}"})')
        time.sleep(2)
    names_ = [n for n in kept if kept[n]]
    common = sorted(set.intersection(*(set(kept[n]) for n in names_))) if names_ else []
    for live in common[-2:]:
        jobs = {n: kept[n][live] for n in names_}
        data = dict(zip(jobs, pool.map(safe(lambda n: get(jobs[n][0])), jobs)))
        base = jobs[names_[0]][1]
        for n in names_:
            body = data[n]
            what = f'{hashlib.sha1(body).hexdigest()[:12]} {len(body)} bytes' if isinstance(body, bytes) else body
            print(f'    live {live} {n:20} {what} date {jobs[n][1] - base:+.3f} s')


# ---- channels

def channels(count):
    # the top streams, then the top ones of each top category (a second page is refused without a login)
    node = 'edges { node { contentClassificationLabels { id } broadcaster { login } } }'
    asked = ['query { streams(first: 30) { %s } }' % node]
    games = [e['node']['name'] for e in gql('query { games(first: 30) { edges { node { name } } } }')['data']['games']['edges']]
    asked += ['query { game(name: %s) { streams(first: 10) { %s } } }' % (json.dumps(name), node) for name in games]
    found = {}
    from concurrent.futures import ThreadPoolExecutor

    def look(login):
        streams = master(login)
        first, media = streams[0][0], get(streams[0][1]).decode()
        return {'login': login, 'ts': '#EXT-X-MAP' not in media, 'source': first.split('RESOLUTION=')[-1].split(',')[0], 'fps': first.split('FRAME-RATE=')[-1].split(',')[0],
                'avc': 'avc1' in first, 'ads': 'twitch-stitched-ad' in media, 'seconds': media.split('#EXTINF:')[-1].split(',')[0], 'qualities': len(streams)}

    def safe(login):
        try:
            return look(login)
        except Exception as error:
            return {'login': login, 'error': str(error)[:80]}

    def listed(query):
        try:
            data = gql(query)['data']
        except Exception:
            return []
        return ((data.get('streams') or (data.get('game') or {}).get('streams') or {}).get('edges')) or []
    with ThreadPoolExecutor(8) as pool:
        for edges in pool.map(listed, asked):
            for e in edges:
                # a channel with a content label can be behind the page's gate for a logged-out viewer
                if (e['node'].get('broadcaster') or {}).get('login') and not e['node']['contentClassificationLabels']:
                    found.setdefault(e['node']['broadcaster']['login'], True)
        for r in pool.map(safe, list(found)[:count]):
            if r.get('ts') and r.get('avc') and r.get('fps', '').startswith('60'):
                print(json.dumps(r))


def setting(text):
    key, _, value = text.partition('=')
    return key, json.loads(value)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='command', required=True)
    c = sub.add_parser('channels')
    c.add_argument('--count', type=int, default=30)
    t = sub.add_parser('types')
    t.add_argument('channel')
    t.add_argument('--types', default='site,popout,channel_home_live,dashboard,embed,frontpage,site@android')
    r = sub.add_parser('run')
    r.add_argument('session')
    r.add_argument('--channel', required=True)
    r.add_argument('--arm', choices=('home', 'other', 'flows', 'real'), required=True)
    r.add_argument('--browser', choices=('firefox', 'brave'), default='firefox')
    r.add_argument('--start', type=float, help='when the first written midroll comes (s since the epoch): the same for sessions side by side')
    r.add_argument('--minutes', type=float, default=5)
    r.add_argument('--hop', type=float, default=0, help='--channel a,b,c in turn, each left this many seconds after its last break')
    r.add_argument('--every', type=float, default=60)
    r.add_argument('--ad', type=float, default=16)
    r.add_argument('--hold', type=float, default=HOLD)
    r.add_argument('--quality', help="soak.py's: the player kept on one quality ('best' or a name); its own choice without it")
    r.add_argument('--reload', metavar='KIND:SECONDS', help='the page builds its player again SECONDS after the first written midroll came: instance, token or soft')
    r.add_argument('--mark', nargs='?', const='playlist', choices=('playlist', 'download'), help='an EXT-X-DISCONTINUITY where a stitch changes the numbers of the stream: by the last playlist given, or by the last segment the player downloaded')
    r.add_argument('--turns', choices=('aligned', 'own'), help='inside a written break every playlist from another flow of the stream (four, one after the other at random): with the numbers Purple gives, or each on its own')
    r.add_argument('--under', action='store_true', help="--turns in what Purple reads, not in what it gives: Purple's own handling of the change")
    r.add_argument('--late', type=int, default=0, help="ms by which the playlist of the poll that restarts the player reaches it after Purple's pause and play")
    r.add_argument('--cut', help='segments cut short, one every --cut-every s: the shares of their bytes kept, e.g. 0.3,0.7')
    r.add_argument('--cut-every', type=float, default=10)
    r.add_argument('--setting', action='append', type=setting)
    r.add_argument('--build')
    r.add_argument('--moz-log', metavar='MODULES', help="soak.py's: Firefox's own log, e.g. timestamp,sync,AudioSink:5,AudioSinkWrapper:5")
    r.add_argument('--out')
    p = sub.add_parser('report')
    p.add_argument('folders', nargs='+')
    p.add_argument('--all', action='store_true')
    p.add_argument('--brief', action='store_true', help='the restarts and the totals only')
    args = ap.parse_args()
    if args.command == 'channels':
        return channels(args.count)
    if args.command == 'types':
        return types(args.channel.strip('/'), args.types.split(','))
    if args.command == 'run':
        return run(args)
    for folder in args.folders:
        report(folder, args.all, args.brief)


if __name__ == '__main__':
    sys.exit(main())
