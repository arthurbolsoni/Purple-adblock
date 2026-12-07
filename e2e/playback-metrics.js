// Playback metrics of the page's <video> for the level 3 soaks: e2e/soak.py's MONITOR reads the first <video> once a
// second (read) and passes it to tick(), which pushes an event at each change. The list is what the testing variant of
// the reference scriptlet logs under "[AD DEBUG]"
// (https://github.com/ryanbr/TwitchAdSolutions, its testing variant, 2026-12-06):
// - playhead freezes, with the buffered ranges, where the playhead stands in them and the decoder's frame counts at
//   the onset, and how long each lasted and how many frames were decoded during it;
// - changes of the picture height;
// - a replaced or removed <video> (a player reload);
// - the playhead advancing while the decoder adds no frame (sound playing, picture frozen);
// - playhead jumps (a seek, a gap jump, a restart);
// - the loading state (readyState below 3 while loading or paused: the loading circle);
// - the page hidden, the <video> paused and played again (with the page's visibility: Twitch pauses hidden pages
//   during ads), media errors and playback rate changes.
// brief() gives the per-second values the soak keeps with each player sample: readyState, networkState, paused,
// hidden, the seconds behind the end of the seekable range, the seconds buffered ahead of the playhead.
// Written here from that list; no code is taken from the script. Every event is { wall, type, ...fields }.
function createPlaybackMetrics(options) {
  const now = options.now || (() => Date.now());
  const push = options.push;
  const ids = new WeakMap();
  let nextId = 1;
  const r1 = (x) => Math.round(x * 10) / 10;
  const r2 = (x) => Math.round(x * 100) / 100;

  function read(video, doc) {
    const hidden = !!doc && doc.visibilityState === 'hidden';
    if (!video) return { element: null, hidden };
    if (!ids.has(video)) ids.set(video, nextId++);
    const ranges = [];
    try {
      const b = video.buffered;
      for (let i = 0; b && i < b.length; i++) ranges.push([r2(b.start(i)), r2(b.end(i))]);
    } catch (e) {}
    let seekableEnd = null;
    try {
      const s = video.seekable;
      if (s && s.length) seekableEnd = s.end(s.length - 1);
    } catch (e) {}
    let frames = null;
    try {
      if (typeof video.getVideoPlaybackQuality === 'function') {
        const q = video.getVideoPlaybackQuality();
        frames = { total: q.totalVideoFrames, dropped: q.droppedVideoFrames, corrupted: q.corruptedVideoFrames ?? null };
      }
    } catch (e) {}
    return {
      element: ids.get(video), currentTime: Number(video.currentTime), paused: !!video.paused, ended: !!video.ended,
      readyState: video.readyState, networkState: video.networkState, height: video.videoHeight || 0, ranges, seekableEnd,
      frames, error: video.error ? video.error.code : null, rate: video.playbackRate, hidden,
    };
  }

  // Where the playhead stands in the buffered ranges: the seconds buffered from it to the end of the range holding it
  // (0 outside every range), the seconds to the next range after it, and for a frozen playhead "stuck" with 4 s or more
  // buffered ahead (the decoder stopped inside data), "gap" with less than 1 s ahead and a later range (a hole),
  // "starved" with less than 1 s ahead and nothing after it, "low" otherwise.
  function position(snap) {
    const t = snap.currentTime;
    const holding = snap.ranges.find(([a, b]) => a <= t + 0.25 && b >= t);
    const ahead = holding ? Math.max(0, holding[1] - t) : 0;
    const next = snap.ranges.find(([a]) => a > t + 0.25);
    const where = ahead >= 4 ? 'stuck' : ahead < 1 && next ? 'gap' : ahead < 1 ? 'starved' : 'low';
    return { ahead: r1(ahead), next: next ? r1(next[0] - t) : null, where };
  }

  const loadingOf = (snap) => !snap.ended && snap.readyState < 3 && (snap.paused || snap.networkState === 2);

  function brief(snap) {
    if (!snap || !snap.element) return { element: null, hidden: snap ? snap.hidden : null };
    return {
      element: snap.element, readyState: snap.readyState, networkState: snap.networkState, paused: snap.paused,
      hidden: snap.hidden, loading: loadingOf(snap),
      behind: snap.seekableEnd === null ? null : r1(snap.seekableEnd - snap.currentTime),
      ahead: position(snap).ahead, ranges: snap.ranges.length,
    };
  }

  const total = (snap) => (snap && snap.frames && typeof snap.frames.total === 'number' ? snap.frames.total : null);
  const state = (snap) => Object.assign({
    currentTime: r1(snap.currentTime), height: snap.height, readyState: snap.readyState, networkState: snap.networkState,
    ranges: snap.ranges.slice(0, 4), moreRanges: Math.max(0, snap.ranges.length - 4), frames: snap.frames,
    error: snap.error, hidden: snap.hidden, loading: loadingOf(snap),
  }, position(snap));

  let last = null;
  let lastAt = 0;
  let height = 0;
  let freeze = null;
  let wedge = null;
  let evidence = null;
  const flags = { hidden: false, paused: null, loading: false, error: null, rate: null };
  const emit = (type, fields, wall) => push(Object.assign({ wall: wall === undefined ? now() : wall, type }, fields));

  function endFreeze(at, how, snap) {
    if (!freeze) return;
    const f = total(snap);
    emit('freezeEnd', {
      seconds: r1((at - freeze.since) / 1000), how, currentTime: snap && snap.element ? r1(snap.currentTime) : null,
      frames: f !== null && freeze.frames !== null && snap.element === freeze.element ? f - freeze.frames : null,
      height: snap && snap.element ? snap.height : null, readyState: snap && snap.element ? snap.readyState : null,
    }, at);
    freeze = null;
  }

  function endWedge(at, how, snap) {
    evidence = null;
    if (!wedge) return;
    const f = total(snap);
    emit('wedgeEnd', {
      seconds: r1((at - wedge.since) / 1000), how,
      advanced: snap && snap.element === wedge.element ? r1(snap.currentTime - wedge.currentTime) : null,
      frames: f !== null && snap.element === wedge.element ? f - wedge.frames : null,
    }, at);
    wedge = null;
  }

  function tick(snap) {
    const at = now();
    const prev = last;
    const prevAt = lastAt;
    last = snap;
    lastAt = at;
    if (snap.hidden !== flags.hidden) {
      flags.hidden = snap.hidden;
      emit('hidden', { on: snap.hidden }, at);
    }
    if (prev && prev.element && prev.element !== snap.element) {
      endFreeze(at, snap.element ? 'element' : 'gone', snap);
      endWedge(at, snap.element ? 'element' : 'gone', snap);
      emit('element', { from: prev.element, to: snap.element, currentTime: snap.element ? r1(snap.currentTime) : null }, at);
      flags.paused = null;
    }
    if (!snap.element) return;

    if (flags.paused !== snap.paused) {
      if (flags.paused !== null) emit(snap.paused ? 'paused' : 'playing', { hidden: snap.hidden, currentTime: r1(snap.currentTime) }, at);
      flags.paused = snap.paused;
    }
    const loading = loadingOf(snap);
    if (loading !== flags.loading) {
      flags.loading = loading;
      emit('loading', { on: loading, readyState: snap.readyState, networkState: snap.networkState, currentTime: r1(snap.currentTime) }, at);
    }
    if (snap.error !== flags.error) {
      flags.error = snap.error;
      if (snap.error !== null) emit('mediaError', { code: snap.error, currentTime: r1(snap.currentTime) }, at);
    }
    if (snap.rate !== flags.rate) {
      if (flags.rate !== null) emit('rate', { from: flags.rate, to: snap.rate }, at);
      flags.rate = snap.rate;
    }
    if (snap.height) {
      if (height && snap.height !== height) emit('picture', { from: height, to: snap.height, currentTime: r1(snap.currentTime) }, at);
      height = snap.height;
    }
    if (!prev || prev.element !== snap.element) return;

    const moved = snap.currentTime - prev.currentTime;
    const elapsed = (at - prevAt) / 1000;
    if (moved - elapsed > 3 || moved < -1) {
      emit('jump', { from: r1(prev.currentTime), to: r1(snap.currentTime), seconds: r1(moved - elapsed) }, at);
    }

    const playing = !snap.paused && !snap.ended && !prev.paused;
    if (snap.paused || snap.ended) {
      endFreeze(at, 'paused', snap);
      endWedge(at, 'paused', snap);
    } else if (playing && Math.abs(moved) < 0.1) {
      if (!freeze) {
        freeze = { since: prevAt, element: snap.element, frames: total(snap) };
        emit('freeze', state(snap), prevAt);
      }
    } else if (freeze) {
      endFreeze(at, 'moving', snap);
    }

    const f0 = total(prev);
    const f1 = total(snap);
    if (f0 !== null && f1 !== null && f1 < f0) {
      endWedge(at, 'counter', snap);
    } else if (!playing || snap.hidden || prev.hidden) {
      // a hidden page decodes no video
      endWedge(at, snap.hidden || prev.hidden ? 'hidden' : 'paused', snap);
    } else if (moved < 0.1) {
      endWedge(at, 'frozen', snap);
    } else if (snap.readyState >= 2 && moved > 0.3 && f0 !== null && f1 !== null) {
      const delta = f1 - f0;
      if (delta <= 1) {
        if (!evidence) evidence = { since: prevAt, currentTime: prev.currentTime, frames: f0, ticks: 0 };
        evidence.ticks++;
        if (!wedge && evidence.ticks >= 2) {
          wedge = { since: evidence.since, element: snap.element, currentTime: evidence.currentTime, frames: evidence.frames };
          emit('wedge', Object.assign(state(snap), { advanced: r1(snap.currentTime - evidence.currentTime), framesDecoded: f1 - evidence.frames }), evidence.since);
        }
      } else if (delta >= 5) {
        endWedge(at, 'frames', snap);
      }
    }
  }

  return { read, tick, brief };
}
