//! Master and media playlists as Twitch serves them (docs/server/playlists.md, docs/server/ads.md).
//!
//! Segments follow one stream clock for every token: global segment `g` starts at `epoch + g * segment`, so a backup
//! token's live segments carry the same `PROGRAM-DATE-TIME` as the main token's (what the merge by time needs, F-13).
//! Breaks are placed on each token's own timeline, counted from its first media playlist poll (B-029: each new token
//! gets its own preroll).

use crate::scenario::{BreakKind, Scenario, Variant};
use chrono::{DateTime, SecondsFormat, Utc};

pub const PLAYLIST_HOST: &str = "https://video-weaver.sim.hls.ttvnw.net";
pub const SEGMENT_HOST: &str = "https://sim.j.cloudfront.hls.ttvnw.net";
/// B-072 (F-62): the host of the archive's media playlists and segments (a cloudfront.net host on Twitch; under
/// ttvnw.net here, so the level 2 bridge forwards it)
pub const ARCHIVE_HOST: &str = "https://archive.sim.ttvnw.net";
/// Stream segments per archive segment (10 s of 2 s segments, B-072).
pub const ARCHIVE_SPAN: i64 = 5;

/// One token's view of the stream.
#[derive(Clone, Debug)]
pub struct Timeline {
    pub session: u64,
    /// Unix ms of global segment 0.
    pub epoch_ms: i64,
    /// Global segment that was the newest at the token's first poll (its timeline's segment 0).
    pub first: i64,
    /// Whether the scenario's breaks apply to this token (its playerType).
    pub breaks: bool,
    /// Segments its playlists end behind the stream clock (the scenario's `lag` for its playerType, B-048).
    pub lag: i64,
    /// How far its `MEDIA-SEQUENCE` runs ahead of `EXT-X-TWITCH-LIVE-SEQUENCE` (the scenario's `ahead`, B-054).
    pub ahead: i64,
    /// Its playlists start at its first segment and grow to the window, as a preroll playlist (B-029, `fromZero`).
    pub from_zero: bool,
    /// How many ms earlier than the stream clock it dates its segments and breaks (the scenario's `earlierMs`, B-057).
    pub earlier_ms: i64,
    /// How much further ahead its `MEDIA-SEQUENCE` runs after each of its breaks is over (`aheadAfterBreak`, B-054).
    pub ahead_after_break: i64,
    /// How many segments sooner than counted from its first poll its breaks come (`breaksSooner`, B-012).
    pub breaks_sooner: i64,
}

impl Timeline {
    /// The global segment its breaks' `at` is counted from: its first poll's, less `breaks_sooner`.
    fn origin(&self) -> i64 {
        self.first - self.breaks_sooner
    }
}

/// Number of files in a rendition folder, for the media loop (a discontinuity where it wraps).
#[derive(Clone, Copy, Debug)]
pub struct Counts {
    pub live: u64,
    pub ad: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Listed {
    pub uri: String,
    pub ad: bool,
}

/// B-066: the short ad segment a recorded pod ends with (0.201 s).
const SHORT_AD_MS: i64 = 200;

pub fn segment_ms(scenario: &Scenario) -> i64 {
    (scenario.segment_seconds * 1000.0).round() as i64
}

/// Global index of the newest segment at `now_ms`.
pub fn newest(scenario: &Scenario, epoch_ms: i64, now_ms: i64) -> i64 {
    (now_ms - epoch_ms).div_euclid(segment_ms(scenario))
}

fn date(ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms).unwrap_or_default().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn master(scenario: &Scenario, session: u64, now_ms: i64) -> String {
    let mut out = String::from("#EXTM3U\n");
    out += &format!("#EXT-X-SESSION-DATA:DATA-ID=\"NODE\",VALUE=\"{}\"\n", SEGMENT_HOST.trim_start_matches("https://"));
    out += &format!("#EXT-X-SESSION-DATA:DATA-ID=\"SERVER-TIME\",VALUE=\"{:.2}\"\n", now_ms as f64 / 1000.0);
    out += "#EXT-X-SESSION-DATA:DATA-ID=\"TRANSCODEMODE\",VALUE=\"cbr_v1\"\n";
    for v in &scenario.variants {
        out += &format!("#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID=\"{0}\",NAME=\"{0}\",AUTOSELECT=YES,DEFAULT=YES\n", v.name);
        out += &format!(
            "#EXT-X-STREAM-INF:BANDWIDTH={},RESOLUTION={},CODECS=\"{}\",VIDEO=\"{}\",FRAME-RATE={:.3}\n",
            v.bandwidth, v.resolution, v.codecs, v.name, v.frame_rate
        );
        out += &format!("{PLAYLIST_HOST}/v1/playlist/{session}/{}.m3u8\n", v.name);
    }
    out
}

/// B-072 (F-62): the archive's master at usher `/vod/<id>.m3u8`: an `EXT-X-MEDIA` group per variant, `index-dvr.m3u8`
/// media playlists on ARCHIVE_HOST.
pub fn archive_master(scenario: &Scenario) -> String {
    let mut out = String::from("#EXTM3U\n");
    out += "#EXT-X-TWITCH-INFO:ORIGIN=\"s3\",B=\"false\",REGION=\"SIM\",USER-IP=\"203.0.113.1\",SERVING-ID=\"simserving\",CLUSTER=\"cloudfront_vod\",USER-COUNTRY=\"XX\",MANIFEST-CLUSTER=\"cloudfront_vod\"\n";
    for v in &scenario.variants {
        out += &format!("#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID=\"{0}\",NAME=\"{0}\",AUTOSELECT=YES,DEFAULT=YES\n", v.name);
        out += &format!(
            "#EXT-X-STREAM-INF:BANDWIDTH={},CODECS=\"{}\",RESOLUTION={},VIDEO=\"{}\",FRAME-RATE={:.3}\n",
            v.bandwidth, v.codecs, v.resolution, v.name, v.frame_rate
        );
        out += &format!("{ARCHIVE_HOST}/archive/{}/index-dvr.m3u8\n", v.name);
    }
    out
}

/// B-072 (F-62): the archive's media playlist at `now_ms`, as Twitch serves a broadcast's archive while it records: an
/// `EVENT` playlist of every complete archive segment from the stream's start, the newest ending `lag` stream segments
/// behind the clock. Archive segment `k` is stream segments 5k to 5k+4, their files joined (`archive_segment_files`),
/// so it carries their timestamps; a discontinuity where the media loop wraps, as in the live playlists. fMP4 lists
/// `PROGRAM-DATE-TIME` and the live `init.mp4` as `init-0.mp4`; TS lists no date-time.
pub fn archive_media(scenario: &Scenario, v: &Variant, lag: i64, counts: Counts, epoch_ms: i64, now_ms: i64) -> String {
    let seg = segment_ms(scenario);
    let complete = ((newest(scenario, epoch_ms, now_ms) - lag + 1).div_euclid(ARCHIVE_SPAN)).max(0);
    let mut out = String::from("#EXTM3U\n");
    out += &format!("#EXT-X-VERSION:{}\n", if v.fmp4 { 6 } else { 3 });
    out += "#EXT-X-TARGETDURATION:10\n";
    out += &format!("#ID3-EQUIV-TDTG:{}\n", &date(now_ms)[..19]);
    out += "#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-TWITCH-ELAPSED-SECS:0.000\n";
    out += &format!("#EXT-X-TWITCH-TOTAL-SECS:{:.3}\n", (complete * ARCHIVE_SPAN * seg) as f64 / 1000.0);
    if v.fmp4 {
        out += "#EXT-X-MAP:URI=\"init-0.mp4\"\n";
    }
    for k in 0..complete {
        let g = k * ARCHIVE_SPAN;
        if k > 0 && counts.live > 0 && g.rem_euclid(counts.live as i64) == 0 {
            out += "#EXT-X-DISCONTINUITY\n";
        }
        if v.fmp4 {
            out += &format!("#EXT-X-PROGRAM-DATE-TIME:{}\n", date(epoch_ms + g * seg));
        }
        out += &format!("#EXTINF:{:.3},\n{k}.{}\n", ARCHIVE_SPAN as f64 * scenario.segment_seconds, if v.fmp4 { "mp4" } else { "ts" });
    }
    out
}

/// B-072: the live files (indexes in the media loop) archive segment `<k>.ts` or `<k>.mp4` joins; None for another name.
pub fn archive_segment_files(name: &str, counts: Counts) -> Option<Vec<u64>> {
    let (stem, ext) = name.split_once('.')?;
    if ext != "ts" && ext != "mp4" {
        return None;
    }
    let k: i64 = stem.parse().ok()?;
    Some((0..ARCHIVE_SPAN).map(|i| (k * ARCHIVE_SPAN + i).rem_euclid(counts.live.max(1) as i64) as u64).collect())
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Live,
    /// SSAI ad segment: break index and position in the break.
    Ad(usize, u64),
}

/// What global segment `g` is for this token, and the MAF break over it, if any.
fn classify(scenario: &Scenario, t: &Timeline, g: i64) -> (Kind, Option<usize>) {
    if !t.breaks {
        return (Kind::Live, None);
    }
    let local = g - t.origin();
    for (i, b) in scenario.breaks.iter().enumerate() {
        if local >= b.at as i64 && local < (b.at + b.segments) as i64 {
            return match b.kind {
                BreakKind::Ssai => (Kind::Ad(i, (local - b.at as i64) as u64), None),
                BreakKind::Maf => (Kind::Live, Some(i)),
            };
        }
    }
    (Kind::Live, None)
}

fn ext(v: &Variant) -> &'static str {
    if v.fmp4 {
        "m4s"
    } else {
        "ts"
    }
}

fn uri(t: &Timeline, v: &Variant, kind: Kind, g: i64) -> String {
    match kind {
        Kind::Live => format!("{SEGMENT_HOST}/v1/segment/{}/{}/live/{g}.{}", t.session, v.name, ext(v)),
        Kind::Ad(b, j) => format!("{SEGMENT_HOST}/v1/segment/{}/{}/ad/{b}-{j}.{}", t.session, v.name, ext(v)),
    }
}

fn map_uri(t: &Timeline, v: &Variant, ad: bool) -> String {
    format!("{SEGMENT_HOST}/v1/segment/{}/{}/{}/init.mp4", t.session, v.name, if ad { "ad" } else { "live" })
}

/// The media playlist a token's player gets at `now_ms`, and the segment URIs it lists (with their ad flag).
pub fn media(scenario: &Scenario, v: &Variant, t: &Timeline, counts: Counts, now_ms: i64) -> (String, Vec<Listed>) {
    let seg = segment_ms(scenario);
    let window = scenario.window as i64;
    // the newest segment of the stream clock this token's playlists reach (B-048: `lag` behind)
    let clock = newest(scenario, t.epoch_ms, now_ms) - t.lag;
    let span = |b: &crate::scenario::Break| (t.origin() + b.at as i64, t.origin() + (b.at + b.segments) as i64);
    // B-066, B-069: segments a break's playlist stays as it was at its last ad segment
    let held = |b: &crate::scenario::Break| (b.hold_ms as i64 + seg - 1) / seg;
    // B-066: segments the playlist keeps a break's ads at its front for, live segments behind them (`blockMs`)
    let kept = |b: &crate::scenario::Break| (b.block_ms as i64 + seg - 1) / seg;
    // B-069: a stitched break whose playlist is frozen now, and the segments it lists: from its first ad segment, growing
    // with the clock to its last (`grow`, once the window lists only ad segments), then held (`holdMs`)
    let frozen = if !t.breaks {
        None
    } else {
        scenario.breaks.iter().filter(|b| b.kind == BreakKind::Ssai).find_map(|b| {
            let (start, end) = span(b);
            if clock >= end + held(b) {
                None
            } else if b.grow && clock - window + 1 >= start {
                Some((start, clock.min(end - 1)))
            } else if clock >= end {
                Some((end - window, end - 1))
            } else {
                None
            }
        })
    };
    // the break whose ads are at the front now, and the last one whose block went: nothing before its end is listed again
    let stitched = |b: &crate::scenario::Break| t.breaks && b.kind == BreakKind::Ssai && b.block_ms > 0;
    let block = scenario.breaks.iter().position(|b| stitched(b) && clock >= span(b).1 && clock < span(b).1 + kept(b));
    let dropped = scenario.breaks.iter().filter(|b| stitched(b) && clock >= span(b).1 + kept(b)).map(|b| span(b).1).max();
    let (first, last) = match (frozen, block) {
        (Some(range), _) => range,
        (None, Some(i)) => ((clock - window + 1).min(span(&scenario.breaks[i]).0), clock),
        (None, None) if t.from_zero => ((clock - window + 1).max(t.first), clock),
        (None, None) => ((clock - window + 1).max(dropped.unwrap_or(i64::MIN)), clock),
    };
    // B-034: once a break is over (the newest segment past it, and its hold), the playlist is live again over its
    // whole window, the positions the ads took included: the broadcast went on under the break
    let over = |g: i64| {
        scenario.breaks.iter().any(|b| {
            let (start, end) = span(b);
            g >= start && g < end && clock >= end + held(b) + kept(b)
        })
    };
    let mut kinds: Vec<(i64, Kind, Option<usize>)> = (first..=last)
        .map(|g| {
            let (k, maf) = if over(g) { (Kind::Live, None) } else { classify(scenario, t, g) };
            (g, k, maf)
        })
        .collect();
    // B-054, B-066: a block's short ad segments past the live ones it covers, which the numbers after it keep
    if let Some(i) = block {
        let b = &scenario.breaks[i];
        let (_, end) = span(b);
        let at = kinds.iter().position(|(g, ..)| *g == end).unwrap_or(kinds.len());
        kinds.splice(at..at, (0..t.ahead_after_break.max(0)).map(|j| (end, Kind::Ad(i, b.segments + j as u64), None)));
    }

    let mut out = String::from("#EXTM3U\n");
    out += &format!("#EXT-X-VERSION:{}\n", if v.fmp4 { 6 } else { 3 });
    out += "#EXT-X-TARGETDURATION:6\n";
    // B-054: the numbers move further ahead once each of the token's breaks is over
    let ended = if t.breaks { scenario.breaks.iter().filter(|b| clock >= span(b).1 + held(b) + kept(b)).count() as i64 } else { 0 };
    out += &format!("#EXT-X-MEDIA-SEQUENCE:{}\n", 1000 + first + t.ahead + t.ahead_after_break * ended);
    // B-066: in front of the first live segment while the ads are the first ones listed
    if !(block.is_some() && matches!(kinds[0].1, Kind::Ad(..))) {
        out += &format!("#EXT-X-TWITCH-LIVE-SEQUENCE:{}\n", 1000 + first);
    }
    out += &format!("#EXT-X-TWITCH-ELAPSED-SECS:{:.3}\n", (first * seg) as f64 / 1000.0);
    out += &format!("#EXT-X-TWITCH-TOTAL-SECS:{:.3}\n", ((last + 1) * seg) as f64 / 1000.0);
    out += &format!(
        "#EXT-X-DATERANGE:ID=\"playlist-creation-{0}\",CLASS=\"timestamp\",START-DATE=\"{1}\",END-ON-NEXT=YES,X-SERVER-TIME=\"{0}.00\"\n",
        now_ms / 1000,
        date(now_ms)
    );

    // markers of the breaks the listed segments belong to (B-007, B-032)
    let mut seen: Vec<usize> = Vec::new();
    for (g, k, maf) in &kinds {
        let index = match (k, maf) {
            (Kind::Ad(b, _), _) => *b,
            (_, Some(b)) => *b,
            _ => continue,
        };
        if seen.contains(&index) {
            continue;
        }
        seen.push(index);
        let b = &scenario.breaks[index];
        let start_g = t.origin() + b.at as i64;
        let start = t.epoch_ms - t.earlier_ms + start_g * seg;
        let duration = b.segments as f64 * scenario.segment_seconds;
        let _ = g;
        match b.kind {
            BreakKind::Ssai => {
                out += &format!(
                    "#EXT-X-DATERANGE:ID=\"stitched-ad-{0}-{1}\",CLASS=\"twitch-stitched-ad\",START-DATE=\"{2}\",DURATION={3:.3},X-TV-TWITCH-AD-ROLL-TYPE=\"{4}\",X-TV-TWITCH-AD-POD-LENGTH=\"1\",X-TV-TWITCH-AD-POD-POSITION=\"0\"\n",
                    start / 1000, b.segments, date(start), duration, b.roll
                );
                out += &format!(
                    "#EXT-X-DATERANGE:ID=\"source-{0}\",CLASS=\"twitch-stream-source\",START-DATE=\"{1}\",DURATION={2:.3},X-TV-TWITCH-STREAM-SOURCE=\"{3}\"\n",
                    start / 1000, date(start), duration, b.title
                );
            }
            BreakKind::Maf => {
                out += &format!(
                    "#EXT-X-DATERANGE:ID=\"maf-ad-{0}-{1}\",CLASS=\"twitch-maf-ad\",START-DATE=\"{2}\",PLANNED-DURATION={3:.3},END-ON-NEXT=YES\n",
                    start / 1000, (duration * 1e9) as u64, date(start), duration
                );
            }
        }
    }

    let mut listed = Vec::new();
    let mut previous: Option<Kind> = None;
    let mut map: Option<String> = None;
    for (g, k, _) in &kinds {
        let ad = matches!(k, Kind::Ad(..));
        let wraps = match k {
            Kind::Live => counts.live > 0 && g.rem_euclid(counts.live as i64) == 0,
            Kind::Ad(_, j) => *j > 0 && counts.ad > 0 && j % counts.ad == 0,
        };
        let changed = match (previous, k) {
            (None, _) => false,
            (Some(Kind::Live), Kind::Live) => false,
            (Some(Kind::Ad(a, _)), Kind::Ad(b, _)) => a != *b,
            _ => true,
        };
        // B-066: the live marker, at the end of the block's ads
        let resumes = block.is_some_and(|i| *k == Kind::Live && matches!(previous, Some(Kind::Ad(a, _)) if a == i));
        if resumes {
            let end = t.epoch_ms - t.earlier_ms + g * seg;
            out += &format!(
                "#EXT-X-DATERANGE:ID=\"source-{}\",CLASS=\"twitch-stream-source\",START-DATE=\"{}\",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE=\"live\"\n",
                end / 1000, date(end)
            );
        }
        if previous.is_some() && (changed || wraps) {
            out += "#EXT-X-DISCONTINUITY\n";
        }
        if resumes {
            out += &format!("#EXT-X-TWITCH-LIVE-SEQUENCE:{}\n", 1000 + g);
        }
        if v.fmp4 {
            let m = map_uri(t, v, ad);
            if map.as_deref() != Some(&m) {
                out += &format!("#EXT-X-MAP:URI=\"{m}\"\n");
                listed.push(Listed { uri: m.clone(), ad });
                map = Some(m);
            }
        }
        // the block's short ad segments end where the live ones start
        let extra = match k {
            Kind::Ad(b, j) if *j >= scenario.breaks[*b].segments => scenario.breaks[*b].segments as i64 + t.ahead_after_break - *j as i64,
            _ => 0,
        };
        out += &format!("#EXT-X-PROGRAM-DATE-TIME:{}\n", date(t.epoch_ms - t.earlier_ms + g * seg - extra * SHORT_AD_MS));
        let title = match k {
            Kind::Live => "live".to_string(),
            Kind::Ad(b, _) => scenario.breaks[*b].title.clone(),
        };
        out += &format!("#EXTINF:{:.3},{}\n", if extra > 0 { SHORT_AD_MS as f64 / 1000.0 } else { scenario.segment_seconds }, title);
        let u = uri(t, v, *k, *g);
        out += &format!("{u}\n");
        listed.push(Listed { uri: u, ad });
        previous = Some(*k);
    }

    // prefetch lines only after a live segment (B-026: none during a break)
    if matches!(previous, Some(Kind::Live)) {
        for p in 1..=scenario.prefetch as i64 {
            let (k, _) = classify(scenario, t, last + p);
            if k != Kind::Live {
                break;
            }
            let u = uri(t, v, Kind::Live, last + p);
            out += &format!("#EXT-X-TWITCH-PREFETCH:{u}\n");
            listed.push(Listed { uri: u, ad: false });
        }
    }
    (out, listed)
}

/// A segment URI path (`/v1/segment/<session>/<variant>/<live|ad>/<name>`) → (variant, ad, file index or init).
#[derive(Debug, PartialEq)]
pub struct SegmentPath {
    pub variant: String,
    pub ad: bool,
    /// `None` for `init.mp4`.
    pub number: Option<u64>,
}

pub fn parse_segment_path(path: &str, counts: Counts) -> Option<SegmentPath> {
    let rest = path.strip_prefix("/v1/segment/")?;
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() != 4 {
        return None;
    }
    let (variant, kind, name) = (parts[1].to_string(), parts[2], parts[3]);
    let ad = match kind {
        "ad" => true,
        "live" => false,
        _ => return None,
    };
    if name == "init.mp4" {
        return Some(SegmentPath { variant, ad, number: None });
    }
    let stem = name.split('.').next()?;
    let number = if ad {
        let j: u64 = stem.split('-').nth(1)?.parse().ok()?;
        j % counts.ad.max(1)
    } else {
        let g: i64 = stem.parse().ok()?;
        g.rem_euclid(counts.live.max(1) as i64) as u64
    };
    Some(SegmentPath { variant, ad, number: Some(number) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scenario::{Break, PlayerType};

    fn scenario(breaks: Vec<Break>, fmp4: bool) -> Scenario {
        Scenario {
            id: "T".into(),
            description: String::new(),
            channel: "simchannel".into(),
            segment_seconds: 2.0,
            window: 6,
            prefetch: 2,
            variants: vec![Variant {
                name: "720p30".into(),
                resolution: "1280x720".into(),
                bandwidth: 3_000_000,
                codecs: "avc1.4D401F,mp4a.40.2".into(),
                frame_rate: 30.0,
                live: "live-720p".into(),
                ad: "ad-720p".into(),
                fmp4,
            }],
            breaks,
            player_types: Default::default(),
            gql: Default::default(),
            playlist_delay_ms: 0,
            shared_breaks: false,
            tokens_in_break: false,
            archive: None,
        }
    }

    const EPOCH: i64 = 1_791_400_000_000;
    const COUNTS: Counts = Counts { live: 30, ad: 15 };

    fn timeline(breaks: bool) -> Timeline {
        Timeline { session: 7, epoch_ms: EPOCH, first: 100, breaks, lag: 0, ahead: 0, from_zero: false, earlier_ms: 0, ahead_after_break: 0, breaks_sooner: 0 }
    }

    fn preroll() -> Break {
        Break { at: 0, segments: 4, kind: BreakKind::Ssai, roll: "PREROLL".into(), title: "Amazon|SIMAD".into(), grow: false, hold_ms: 0, block_ms: 0 }
    }

    fn midroll() -> Break {
        Break { at: 10, segments: 4, kind: BreakKind::Ssai, roll: "MIDROLL".into(), title: "Amazon|SIMAD".into(), grow: false, hold_ms: 0, block_ms: 0 }
    }

    #[test]
    fn master_lists_each_variant_with_its_media_group_and_playlist_url() {
        let s = scenario(vec![], false);
        let text = master(&s, 7, EPOCH);
        assert!(text.contains("#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID=\"720p30\",NAME=\"720p30\""));
        assert!(text.contains("#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS=\"avc1.4D401F,mp4a.40.2\",VIDEO=\"720p30\",FRAME-RATE=30.000"));
        assert!(text.contains("https://video-weaver.sim.hls.ttvnw.net/v1/playlist/7/720p30.m3u8"));
    }

    #[test]
    fn live_playlist_has_window_segments_program_date_time_and_prefetch() {
        let s = scenario(vec![], false);
        let now = EPOCH + 110 * 2000 + 500; // newest global segment 110
        let (text, listed) = media(&s, &s.variants[0], &timeline(true), COUNTS, now);
        assert!(text.contains("#EXT-X-MEDIA-SEQUENCE:1105\n"));
        assert_eq!(text.matches("#EXTINF:2.000,live\n").count(), 6);
        assert!(text.contains(&format!(
            "#EXT-X-PROGRAM-DATE-TIME:{}\n#EXTINF:2.000,live\nhttps://sim.j.cloudfront.hls.ttvnw.net/v1/segment/7/720p30/live/105.ts\n",
            date(EPOCH + 105 * 2000)
        )));
        assert_eq!(text.matches("#EXT-X-TWITCH-PREFETCH:").count(), 2);
        assert!(text.ends_with("#EXT-X-TWITCH-PREFETCH:https://sim.j.cloudfront.hls.ttvnw.net/v1/segment/7/720p30/live/112.ts\n"));
        assert!(listed.iter().all(|l| !l.ad));
        assert!(!text.contains("DISCONTINUITY"));
        assert!(!text.contains("stitched"));
    }

    #[test]
    fn a_preroll_lists_ad_segments_with_the_stitched_marker_and_no_prefetch() {
        let s = scenario(vec![preroll()], false);
        let now = EPOCH + 102 * 2000; // the token's timeline at segment 2: ads 0..2 listed
        let (text, listed) = media(&s, &s.variants[0], &timeline(true), COUNTS, now);
        assert_eq!(text.matches("#EXTINF:2.000,Amazon|SIMAD\n").count(), 3);
        assert_eq!(text.matches("#EXTINF:2.000,live\n").count(), 3);
        assert!(text.contains("CLASS=\"twitch-stitched-ad\""));
        assert!(text.contains("X-TV-TWITCH-AD-ROLL-TYPE=\"PREROLL\""));
        assert!(text.contains("X-TV-TWITCH-STREAM-SOURCE=\"Amazon|SIMAD\""));
        assert_eq!(text.matches("#EXT-X-DISCONTINUITY\n").count(), 1);
        assert!(!text.contains("PREFETCH"));
        assert_eq!(listed.iter().filter(|l| l.ad).count(), 3);
        assert!(listed.iter().filter(|l| l.ad).all(|l| l.uri.contains("/ad/0-")));
    }

    #[test]
    fn after_the_break_the_playlist_is_live_again() {
        let s = scenario(vec![preroll()], false);
        let now = EPOCH + 112 * 2000; // timeline segment 12: the break (0..3) is out of the window
        let (text, listed) = media(&s, &s.variants[0], &timeline(true), COUNTS, now);
        assert!(!text.contains("stitched"));
        assert!(listed.iter().all(|l| !l.ad));
        assert_eq!(text.matches("PREFETCH").count(), 2);
    }

    #[test]
    fn once_the_break_is_over_the_whole_window_is_live() {
        // B-034: when a break ends the live playlist comes back over its whole window, the ad positions live again
        let s = scenario(vec![preroll()], false);
        let (text, listed) = media(&s, &s.variants[0], &timeline(true), COUNTS, EPOCH + 105 * 2000); // break 100..103
        assert!(text.contains("#EXT-X-MEDIA-SEQUENCE:1100\n"));
        assert_eq!(text.matches("#EXTINF:2.000,live\n").count(), 6);
        assert!(text.contains("/live/100.ts\n"));
        assert!(listed.iter().all(|l| !l.ad));
        assert!(!text.contains("stitched"));
        assert!(!text.contains("DISCONTINUITY"));
    }

    #[test]
    fn a_player_type_without_breaks_stays_live_through_the_break() {
        let s = scenario(vec![preroll()], false);
        let (text, listed) = media(&s, &s.variants[0], &timeline(false), COUNTS, EPOCH + 102 * 2000);
        assert!(!text.contains("stitched"));
        assert!(listed.iter().all(|l| !l.ad));
    }

    #[test]
    fn a_maf_break_marks_live_segments_with_twitch_maf_ad() {
        let maf = Break { at: 1, segments: 30, kind: BreakKind::Maf, roll: "MIDROLL".into(), title: String::new(), grow: false, hold_ms: 0, block_ms: 0 };
        let s = scenario(vec![maf], false);
        let (text, listed) = media(&s, &s.variants[0], &timeline(true), COUNTS, EPOCH + 103 * 2000);
        assert!(text.contains("CLASS=\"twitch-maf-ad\""));
        assert!(text.contains("PLANNED-DURATION=60.000"));
        assert!(listed.iter().all(|l| !l.ad));
        assert_eq!(text.matches("#EXTINF:2.000,live\n").count(), 6);
    }

    #[test]
    fn the_live_media_loop_wrap_gets_a_discontinuity() {
        let s = scenario(vec![], false);
        let (text, _) = media(&s, &s.variants[0], &timeline(true), COUNTS, EPOCH + 122 * 2000); // 117..122, wraps at 120
        assert_eq!(text.matches("#EXT-X-DISCONTINUITY\n").count(), 1);
    }

    #[test]
    fn fmp4_playlists_carry_the_map_of_each_rendition() {
        let s = scenario(vec![preroll()], true);
        let (text, listed) = media(&s, &s.variants[0], &timeline(true), COUNTS, EPOCH + 102 * 2000);
        assert!(text.starts_with("#EXTM3U\n#EXT-X-VERSION:6\n"));
        assert!(text.contains("#EXT-X-MAP:URI=\"https://sim.j.cloudfront.hls.ttvnw.net/v1/segment/7/720p30/live/init.mp4\""));
        assert!(text.contains("#EXT-X-MAP:URI=\"https://sim.j.cloudfront.hls.ttvnw.net/v1/segment/7/720p30/ad/init.mp4\""));
        assert!(text.contains(".m4s\n"));
        assert!(listed.iter().any(|l| l.ad && l.uri.ends_with("/ad/init.mp4")));
    }

    #[test]
    fn backups_share_the_stream_clock() {
        let s = scenario(vec![preroll()], false);
        let main = media(&s, &s.variants[0], &timeline(true), COUNTS, EPOCH + 112 * 2000).0;
        let backup = media(&s, &s.variants[0], &Timeline { session: 8, epoch_ms: EPOCH, first: 110, breaks: false, lag: 0, ahead: 0, from_zero: false, earlier_ms: 0, ahead_after_break: 0, breaks_sooner: 0 }, COUNTS, EPOCH + 112 * 2000).0;
        let dates = |t: &str| t.lines().filter(|l| l.starts_with("#EXT-X-PROGRAM-DATE-TIME")).map(String::from).collect::<Vec<_>>();
        assert_eq!(dates(&main), dates(&backup));
    }

    #[test]
    fn a_lagging_token_ends_its_playlist_behind_the_stream_clock() {
        let s = scenario(vec![], false);
        let now = EPOCH + 130 * 2000;
        let sequence = |lag: i64| {
            let t = Timeline { session: 9, epoch_ms: EPOCH, first: 100, breaks: false, lag, ahead: 0, from_zero: false, earlier_ms: 0, ahead_after_break: 0, breaks_sooner: 0 };
            let text = media(&s, &s.variants[0], &t, COUNTS, now).0;
            text.lines().find_map(|l| l.strip_prefix("#EXT-X-MEDIA-SEQUENCE:")).unwrap().parse::<i64>().unwrap()
        };
        assert_eq!(sequence(0) - sequence(3), 3);
    }

    #[test]
    fn a_token_ahead_numbers_the_same_segments_higher_and_keeps_the_live_sequence() {
        let s = scenario(vec![], false);
        let now = EPOCH + 130 * 2000;
        let text = |ahead: i64| media(&s, &s.variants[0], &Timeline { session: 9, epoch_ms: EPOCH, first: 100, breaks: false, lag: 0, ahead, from_zero: false, earlier_ms: 0, ahead_after_break: 0, breaks_sooner: 0 }, COUNTS, now).0;
        let tag = |t: &str, name: &str| t.lines().find_map(|l| l.strip_prefix(name)).unwrap().parse::<i64>().unwrap();
        let (page, backup) = (text(2), text(0));
        assert_eq!(tag(&page, "#EXT-X-MEDIA-SEQUENCE:") - tag(&backup, "#EXT-X-MEDIA-SEQUENCE:"), 2);
        assert_eq!(tag(&page, "#EXT-X-TWITCH-LIVE-SEQUENCE:"), tag(&backup, "#EXT-X-TWITCH-LIVE-SEQUENCE:"));
        let rest = |t: &str| t.lines().filter(|l| !l.starts_with("#EXT-X-MEDIA-SEQUENCE:")).map(String::from).collect::<Vec<_>>();
        assert_eq!(rest(&page), rest(&backup));
    }

    #[test]
    fn a_token_dated_earlier_lists_the_same_segments_and_live_numbers_with_earlier_date_times() {
        let s = scenario(vec![], false);
        let now = EPOCH + 130 * 2000;
        let text = |earlier_ms: i64| media(&s, &s.variants[0], &Timeline { session: 9, epoch_ms: EPOCH, first: 100, breaks: false, lag: 0, ahead: 0, from_zero: false, earlier_ms, ahead_after_break: 0, breaks_sooner: 0 }, COUNTS, now).0;
        let (page, backup) = (text(1000), text(0));
        let dates = |t: &str| t.lines().filter_map(|l| l.strip_prefix("#EXT-X-PROGRAM-DATE-TIME:")).map(|d| chrono::DateTime::parse_from_rfc3339(d).unwrap().timestamp_millis()).collect::<Vec<_>>();
        assert!(dates(&page).iter().zip(dates(&backup)).all(|(p, b)| b - p == 1000));
        let rest = |t: &str| t.lines().filter(|l| !l.starts_with("#EXT-X-PROGRAM-DATE-TIME:") && !l.starts_with("#EXT-X-DATERANGE")).map(String::from).collect::<Vec<_>>();
        assert_eq!(rest(&page), rest(&backup));
    }

    #[test]
    fn breaks_sooner_brings_a_token_its_break_that_many_segments_earlier() {
        // the midroll comes `at` segments after the token's first poll (100); 13 sooner, 2 segments after it
        let s = scenario(vec![midroll()], false);
        let at = s.breaks[0].at as i64;
        let ads = |sooner: i64, g: i64| {
            let t = Timeline { session: 9, epoch_ms: EPOCH, first: 100, breaks: true, lag: 0, ahead: 0, from_zero: false, earlier_ms: 0, ahead_after_break: 0, breaks_sooner: sooner };
            media(&s, &s.variants[0], &t, COUNTS, EPOCH + g * 2000).1.iter().filter(|l| l.ad).count()
        };
        assert_eq!((ads(0, 100 + at - 1), ads(0, 100 + at)), (0, 1));
        assert_eq!((ads(at - 2, 101), ads(at - 2, 102), ads(at - 2, 103)), (0, 1, 2));
    }

    #[test]
    fn a_token_numbers_further_ahead_once_its_break_is_over() {
        let s = scenario(vec![midroll()], false);
        let t = Timeline { session: 9, epoch_ms: EPOCH, first: 100, breaks: true, lag: 0, ahead: 2, from_zero: false, earlier_ms: 0, ahead_after_break: 4, breaks_sooner: 0 };
        let offset = |now: i64| {
            let text = media(&s, &s.variants[0], &t, COUNTS, now).0;
            let tag = |name: &str| text.lines().find_map(|l| l.strip_prefix(name)).unwrap().parse::<i64>().unwrap();
            tag("#EXT-X-MEDIA-SEQUENCE:") - tag("#EXT-X-TWITCH-LIVE-SEQUENCE:")
        };
        let b = &s.breaks[0];
        let end = 100 + (b.at + b.segments) as i64;
        assert_eq!((offset(EPOCH + (end - 1) * 2000), offset(EPOCH + end * 2000)), (2, 6));
    }

    #[test]
    fn a_from_zero_token_starts_its_playlist_at_its_first_segment_numbered_0() {
        let s = scenario(vec![preroll()], false);
        let t = Timeline { session: 9, epoch_ms: EPOCH, first: 100, breaks: true, lag: 0, ahead: -1100, from_zero: true, earlier_ms: 0, ahead_after_break: 0, breaks_sooner: 0 };
        let tag = |text: &str, name: &str| text.lines().find_map(|l| l.strip_prefix(name)).unwrap().parse::<i64>().unwrap();
        let first = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 100 * 2000).0;
        assert_eq!((tag(&first, "#EXT-X-MEDIA-SEQUENCE:"), first.matches("#EXTINF").count()), (0, 1));
        let later = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 103 * 2000).0;
        assert_eq!((tag(&later, "#EXT-X-MEDIA-SEQUENCE:"), later.matches("#EXTINF").count()), (0, 4));
    }

    #[test]
    fn segment_paths_resolve_to_the_rendition_files() {
        assert_eq!(
            parse_segment_path("/v1/segment/7/720p30/live/122.ts", COUNTS),
            Some(SegmentPath { variant: "720p30".into(), ad: false, number: Some(2) })
        );
        assert_eq!(
            parse_segment_path("/v1/segment/7/720p30/ad/0-16.ts", COUNTS),
            Some(SegmentPath { variant: "720p30".into(), ad: true, number: Some(1) })
        );
        assert_eq!(
            parse_segment_path("/v1/segment/7/720p30/ad/init.mp4", COUNTS),
            Some(SegmentPath { variant: "720p30".into(), ad: true, number: None })
        );
        assert_eq!(parse_segment_path("/v1/segment/7/720p30/other/1.ts", COUNTS), None);
        let _ = PlayerType::default();
    }

    fn pod(grow: bool, hold_ms: u64) -> Break {
        Break { at: 10, segments: 20, kind: BreakKind::Ssai, roll: "MIDROLL".into(), title: "Amazon|SIMAD".into(), grow, hold_ms, block_ms: 0 }
    }

    fn sequence(text: &str) -> i64 {
        text.lines().find_map(|l| l.strip_prefix("#EXT-X-MEDIA-SEQUENCE:")).unwrap().parse().unwrap()
    }

    fn uris(listed: &[Listed]) -> Vec<String> {
        listed.iter().map(|l| l.uri.clone()).collect()
    }

    #[test]
    fn a_growing_pod_slides_in_then_keeps_its_first_ad_segment_and_grows() {
        // B-069: the ad segments enter at the end of the window; once it lists only ad segments, MEDIA-SEQUENCE stays
        // at the first one and the playlist grows by one ad segment a segment's time
        let s = scenario(vec![pod(true, 0)], false);
        let t = timeline(true); // break: global 110..130
        let (text, listed) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 113 * 2000);
        assert_eq!((sequence(&text), listed.iter().filter(|l| l.ad).count(), listed.len()), (1108, 4, 6));
        let (text, listed) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 115 * 2000);
        assert_eq!((sequence(&text), listed.iter().filter(|l| l.ad).count(), listed.len()), (1110, 6, 6));
        let (text, listed) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 120 * 2000);
        assert_eq!((sequence(&text), listed.len()), (1110, 11));
        assert!(listed.iter().all(|l| l.ad));
        assert!(!text.contains("PREFETCH"));
    }

    #[test]
    fn a_held_pod_lists_the_same_segments_until_its_hold_is_over_then_the_live_window_numbered_past_it() {
        // B-066, B-069: after its last ad segment the playlist stays the same, no live segment behind, for holdMs;
        // then the live window at the stream clock, its numbers past the break's end by the time held
        let s = scenario(vec![pod(true, 6000)], false);
        let t = timeline(true);
        let (end, _) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 129 * 2000);
        let (held, held_listed) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 132 * 2000 + 1500);
        assert_eq!((sequence(&end), sequence(&held), held_listed.len()), (1110, 1110, 20));
        assert_eq!(uris(&media(&s, &s.variants[0], &t, COUNTS, EPOCH + 129 * 2000).1), uris(&held_listed));
        assert!(held_listed.iter().all(|l| l.ad));
        let (after, listed) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 133 * 2000);
        assert_eq!(sequence(&after), 1128);
        assert!(listed.iter().all(|l| !l.ad));
        assert!(!after.contains("stitched"));
    }

    #[test]
    fn a_block_kept_after_the_break_has_the_live_segments_behind_it_and_goes_in_one_step_with_their_numbers() {
        // B-066, B-054: the ads stay at the front, MEDIA-SEQUENCE still, live segments behind a live marker; one ad
        // segment more than the live ones the break covers, so the page numbers the stream one further ahead after it
        let s = scenario(vec![Break { block_ms: 10_000, ..midroll() }], false);
        let t = Timeline { ahead_after_break: 1, ..timeline(true) }; // break: global 110..114, block until 119
        let at = |g: i64| media(&s, &s.variants[0], &t, COUNTS, EPOCH + g * 2000);
        let number = |text: &str, listed: &[Listed], g: i64| sequence(text) + listed.iter().position(|l| l.uri.ends_with(&format!("/live/{g}.ts"))).unwrap() as i64;

        // the last ad segment of the break: as without a block
        let (text, listed) = at(113);
        assert_eq!((sequence(&text), listed.len()), (1108, 6));
        assert!(!text.contains("STREAM-SOURCE=\"live\"") && !text.contains("PREFETCH"));
        // the first live segment behind it: the window still slides over the live segments before the ads, whose live
        // number the header has; the one behind the ads has a tag of its own (twitch.tv, 2026-12-26: 6 live, 8 ads, 1 live)
        let (text, listed) = at(114);
        assert_eq!((sequence(&text), number(&text, &listed, 114)), (1109, 1115));
        let tags: Vec<&str> = text.lines().filter_map(|l| l.strip_prefix("#EXT-X-TWITCH-LIVE-SEQUENCE:")).collect();
        assert_eq!(tags, ["1109", "1114"]);
        // the ads at the front
        let (text, listed) = at(118);
        assert_eq!((sequence(&text), number(&text, &listed, 114), listed.iter().filter(|l| l.ad).count()), (1110, 1115, 5));
        assert_eq!(text.matches("#EXTINF:0.200,Amazon|SIMAD\n").count(), 1);
        let end = date(EPOCH + 114 * 2000);
        let marker = text.find(&format!("CLASS=\"twitch-stream-source\",START-DATE=\"{end}\",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE=\"live\"")).unwrap();
        let live = text.find(&format!("#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:1114\n#EXT-X-PROGRAM-DATE-TIME:{end}\n#EXTINF:2.000,live\n")).unwrap();
        assert!(text.find("/ad/0-4.ts").unwrap() < marker && marker < live);
        assert_eq!(text.matches("#EXT-X-TWITCH-LIVE-SEQUENCE:").count(), 1);
        assert_eq!(text.matches("#EXT-X-TWITCH-PREFETCH:").count(), 2);
        // the block gone: only the live segments that were behind it, under the same numbers
        let (text, listed) = at(119);
        assert_eq!((sequence(&text), number(&text, &listed, 118), listed.iter().filter(|l| l.ad).count(), listed.len()), (1115, 1119, 0, 8));
        assert!(text.contains("#EXT-X-TWITCH-LIVE-SEQUENCE:1114\n") && !text.contains("stitched") && !text.contains("DISCONTINUITY"));
        assert_eq!(sequence(&at(125).0), 1121);
    }

    #[test]
    fn the_archive_lists_every_complete_10_s_segment_lag_segments_behind_the_clock() {
        let s = scenario(vec![], false);
        // stream clock at 23, lag 2: segments 0 to 21 done, archive segments 0 to 3 (stream 0 to 19) complete
        let text = archive_media(&s, &s.variants[0], 2, COUNTS, EPOCH, EPOCH + 23 * 2000 + 500);
        assert!(text.contains("#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-TWITCH-ELAPSED-SECS:0.000\n"));
        assert!(text.contains("#EXT-X-TWITCH-TOTAL-SECS:40.000\n"));
        assert_eq!(text.matches("#EXTINF:10.000,\n").count(), 4);
        assert!(text.ends_with("#EXTINF:10.000,\n3.ts\n"));
        assert!(!text.contains("PROGRAM-DATE-TIME") && !text.contains("EXT-X-MAP") && !text.contains("stitched"));
    }

    #[test]
    fn an_fmp4_archive_lists_its_map_its_date_times_and_a_discontinuity_where_the_media_loop_wraps() {
        let s = scenario(vec![], true);
        // 30 live files: the loop wraps at stream segment 30, archive segment 6
        let text = archive_media(&s, &s.variants[0], 0, COUNTS, EPOCH, EPOCH + 40 * 2000);
        assert!(text.contains("#EXT-X-VERSION:6\n") && text.contains("#EXT-X-MAP:URI=\"init-0.mp4\"\n"));
        assert_eq!(text.matches("#EXT-X-DISCONTINUITY\n").count(), 1);
        assert!(text.contains(&format!("#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME:{}\n#EXTINF:10.000,\n6.mp4\n", date(EPOCH + 30 * 2000))));
    }

    #[test]
    fn an_archive_segment_joins_five_live_files_of_the_loop() {
        assert_eq!(archive_segment_files("7.ts", COUNTS), Some(vec![5, 6, 7, 8, 9]));
        assert_eq!(archive_segment_files("0.mp4", COUNTS), Some(vec![0, 1, 2, 3, 4]));
        assert_eq!(archive_segment_files("index-dvr.m3u8", COUNTS), None);
        assert_eq!(archive_segment_files("x.ts", COUNTS), None);
    }

    #[test]
    fn a_hold_without_growth_keeps_the_window_of_the_last_ad_segment() {
        let s = scenario(vec![Break { segments: 4, ..pod(false, 4000) }], false); // break: global 110..114
        let t = timeline(true);
        let (at_end, at_end_listed) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 113 * 2000);
        let (held, held_listed) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 115 * 2000);
        assert_eq!((sequence(&at_end), sequence(&held)), (1108, 1108));
        assert_eq!(uris(&at_end_listed), uris(&held_listed));
        let (after, listed) = media(&s, &s.variants[0], &t, COUNTS, EPOCH + 116 * 2000);
        assert_eq!(sequence(&after), 1111);
        assert!(listed.iter().all(|l| !l.ad));
    }
}
