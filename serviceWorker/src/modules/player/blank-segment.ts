// Blank segment for ad segments no backup could replace (F-14, T-502).
//
// The file is BLANK_MP4 of TwitchAdSolutions' uBlock Origin scriptlet, the one Brave ships (hookWorkerFetch,
// `BLANK_MP4`), byte for byte:
//   by ryanbr, the maintained fork, at commit 74f1248: https://github.com/ryanbr/TwitchAdSolutions/tree/74f1248f22a61fcbb559882f93cb60ca25b414e8
//   by pixeltris, the original project: https://github.com/pixeltris/TwitchAdSolutions
//   Brave ships the same file without its first line, the uBO resource header, at commit 6034635:
//   https://github.com/brave/adblock-resources/tree/60346357addf85035833f3731cb025b058f9600d
//   (THIRD-PARTY-NOTICES.md)
// It is an fMP4 init segment only (ftyp + moov with an mp4a and an avc1 track, no samples): the player gets a valid
// file with nothing to play instead of the ad. There it is a base64 string; here it is written box by box, because the
// Chrome Web Store refuses encoded data the code decodes (T-708).
//
// MIT License (TwitchAdSolutions: pixeltris/TwitchAdSolutions and its fork ryanbr/TwitchAdSolutions)
//
// Copyright (c) 2020-present TwitchAdSolutions Contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

type Bytes = number[];

const u16 = (...values: number[]): Bytes => values.flatMap((v) => [(v >>> 8) & 255, v & 255]);
const u32 = (...values: number[]): Bytes => values.flatMap((v) => [...u16(v >>> 16), ...u16(v & 0xffff)]);
const zeros = (count: number): Bytes => new Array(count).fill(0);
const ascii = (text: string): Bytes => [...text].map((c) => c.charCodeAt(0));

// ISO/IEC 14496-12: size, type, content; a full box starts with its version (0 in all of these) and flags
const box = (type: string, ...content: Bytes[]): Bytes => {
  const bytes = content.flat();
  return [...u32(8 + bytes.length), ...ascii(type), ...bytes];
};
const fullBox = (type: string, flags: number, ...content: Bytes[]): Bytes => box(type, u32(flags), ...content);

// ISO/IEC 14496-1: tag, size on four bytes, content
const descriptor = (tag: number, ...content: Bytes[]): Bytes => {
  const bytes = content.flat();
  return [tag, 0x80, 0x80, 0x80, bytes.length, ...bytes];
};

const FIXED_ONE = 0x00010000; // 1.0 in 16.16
const UNITY_MATRIX = u32(FIXED_ONE, 0, 0, 0, FIXED_ONE, 0, 0, 0, 0x40000000);
const LANGUAGE_UND = 0x55c4;
const WIDTH = 640;
const HEIGHT = 360;
const SAMPLE_RATE = 48000;

interface Track {
  id: number;
  volume: number;
  size: [number, number];
  timescale: number;
  handler: string;
  handlerName: string;
  mediaHeader: Bytes;
  sampleEntry: Bytes;
}

const trak = (track: Track): Bytes =>
  box(
    "trak",
    // flags: enabled, in the movie; times and duration 0
    fullBox("tkhd", 3, u32(0, 0, track.id, 0, 0), zeros(8), u16(0, 0, track.volume, 0), UNITY_MATRIX, u16(track.size[0], 0, track.size[1], 0)),
    box(
      "mdia",
      fullBox("mdhd", 0, u32(0, 0, track.timescale, 0), u16(LANGUAGE_UND, 0)),
      fullBox("hdlr", 0, u32(0), ascii(track.handler), zeros(12), ascii(track.handlerName), [0]),
      box(
        "minf",
        track.mediaHeader,
        // the media is in the same file
        box("dinf", fullBox("dref", 0, u32(1), fullBox("url ", 1))),
        // one sample description and no samples
        box("stbl", fullBox("stsd", 0, u32(1), track.sampleEntry), fullBox("stts", 0, u32(0)), fullBox("stsc", 0, u32(0)), fullBox("stsz", 0, u32(0, 0)), fullBox("stco", 0, u32(0))),
      ),
    ),
  );

// AAC-LC, 48 kHz, stereo
const mp4a = box(
  "mp4a",
  zeros(6),
  u16(1),
  zeros(8),
  u16(2, 16),
  zeros(4),
  u16(SAMPLE_RATE, 0),
  fullBox(
    "esds",
    0,
    descriptor(
      0x03, // elementary stream
      u16(1),
      [0],
      descriptor(0x04, [0x40, 0x15], zeros(11), descriptor(0x05, [0x11, 0x90])), // decoder: AAC, its AudioSpecificConfig
      descriptor(0x06, [0x02]), // sync layer: MP4
    ),
  ),
);

// H.264 Main, level 3.0, 640x360
const SPS = [
  0x67, 0x4d, 0x40, 0x1e, 0x96, 0x52, 0x81, 0x40, 0x5f, 0xf2, 0xe0, 0x2d, 0x40, 0x40, 0x40, 0x50, 0x00, 0x00,
  0x3e, 0x80, 0x00, 0x0e, 0xa6, 0x0e, 0x00, 0x00, 0x1e, 0x84, 0x00, 0x03, 0xd0, 0x96, 0xef, 0x2e, 0x0a,
];
const PPS = [0x68, 0xeb, 0x8f, 0x20];
const avc1 = box(
  "avc1",
  zeros(6),
  u16(1),
  zeros(16),
  u16(WIDTH, HEIGHT, 72, 0, 72, 0), // 72 dpi
  zeros(4),
  u16(1),
  zeros(32),
  u16(24, 0xffff), // 24-bit color, no palette
  box("avcC", [1, SPS[1], SPS[2], SPS[3], 0xff, 0xe1], u16(SPS.length), SPS, [1], u16(PPS.length), PPS),
);

const blankMp4 = (): Uint8Array =>
  Uint8Array.from([
    ...box("ftyp", ascii("mp42"), u32(1), ascii("isommp42dashavc1iso6hlsf")),
    ...box(
      "moov",
      fullBox("mvhd", 0, u32(0, 0, 100000, 0, FIXED_ONE), u16(0x0100), zeros(10), UNITY_MATRIX, zeros(24), u32(3)),
      trak({
        id: 1,
        volume: 0x0100,
        size: [0, 0],
        timescale: SAMPLE_RATE,
        handler: "soun",
        handlerName: "SoundHandler",
        mediaHeader: fullBox("smhd", 0, zeros(4)),
        sampleEntry: mp4a,
      }),
      trak({
        id: 2,
        volume: 0,
        size: [WIDTH, HEIGHT],
        timescale: 1000000,
        handler: "vide",
        handlerName: "VideoHandler",
        mediaHeader: fullBox("vmhd", 1, zeros(8)),
        sampleEntry: avc1,
      }),
      // track, sample description, then the default duration, size and flags of a fragment's samples
      box("mvex", fullBox("trex", 0, u32(1, 1, 46, 0, 0x02800000)), fullBox("trex", 0, u32(2, 1, 33333, 0, 0x02400000))),
    ),
  ]);

let bytes: Uint8Array | null = null;

// A new response with the blank segment for each request (a body can be read once).
export function blankSegment(): Response {
  bytes ??= blankMp4();
  return new Response(bytes.slice(), { headers: { "Content-Type": "video/mp4" } });
}
