// T-708: in the bundle, stands for the base64 decoder m3u8-parser imports for the Widevine PSSH of an EXT-X-KEY
// (serviceWorker/build.ts). Purple reads the variants of a master and no key, so the PSSH is left empty.
export default function noPssh(_base64: string): Uint8Array {
  return new Uint8Array(0);
}
