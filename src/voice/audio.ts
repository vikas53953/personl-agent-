/**
 * Sprint 3, V rows: what the app itself checks in a voice note's bytes, with no audio library.
 * An Ogg Opus file is told by its pages: each starts with `OggS`, has a whole body and a
 * matching checksum, and the first one holds `OpusHead`. Its length comes from the last
 * granule position (48 kHz samples) minus the pre-skip, which is the decoded length
 * without decoding anything.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

/** The Ogg page checksum: CRC-32, polynomial 0x04c11db7, start 0, not reflected. */
export function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ b) & 0xff]!) >>> 0;
  return crc >>> 0;
}

export type OggCheck = { ok: true; seconds: number } | { ok: false };

const at = (b: Uint8Array, i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));

/**
 * S3-V6: Ogg Opus or not. Refuses a zero-byte file, a file that is not Ogg, a cut or
 * corrupted page, an Ogg stream that is not Opus (Vorbis), and a file with more than one
 * stream in it. Returns the length in seconds from the stream's own numbers.
 */
export function checkOggOpus(b: Uint8Array): OggCheck {
  if (b.length < 28 || !at(b, 0, 'OggS')) return { ok: false };
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 0;
  let page = 0;
  let serial: number | undefined;
  let preSkip = 0;
  let last = -1n;
  while (i < b.length) {
    if (i + 27 > b.length || !at(b, i, 'OggS') || b[i + 4] !== 0) return { ok: false };
    const nseg = b[i + 26]!;
    if (i + 27 + nseg > b.length) return { ok: false };
    let body = 0;
    for (let k = 0; k < nseg; k++) body += b[i + 27 + k]!;
    const end = i + 27 + nseg + body;
    if (end > b.length) return { ok: false };
    // The checksum is over the whole page with its own field read as zero.
    const copy = b.slice(i, end);
    copy.fill(0, 22, 26);
    if (oggCrc(copy) !== view.getUint32(i + 22, true)) return { ok: false };
    const s = view.getUint32(i + 14, true);
    const data = i + 27 + nseg;
    if (page === 0) {
      // The first page starts the stream and holds the Opus head alone (RFC 7845).
      if ((b[i + 5]! & 0x02) === 0 || body < 19 || !at(b, data, 'OpusHead')) return { ok: false };
      if ((b[data + 8]! & 0xf0) !== 0 || b[data + 9] === 0) return { ok: false };
      preSkip = view.getUint16(data + 10, true);
      serial = s;
    } else {
      if (s !== serial) return { ok: false }; // a second stream: not a plain voice note
      if (page === 1 && !at(b, data, 'OpusTags')) return { ok: false };
      const g = view.getBigInt64(i + 6, true);
      if (g !== -1n) last = g;
    }
    page++;
    i = end;
  }
  if (page < 3 || last < 0n) return { ok: false }; // head and tags but no sound
  const samples = Number(last) - preSkip;
  return { ok: true, seconds: Math.max(0, samples) / 48_000 };
}

/** The engine's input: 16 kHz, mono, 16-bit PCM. */
export const WAV_RATE = 16_000;
const BYTES_PER_SECOND = WAV_RATE * 2;

/** Raw 16 kHz mono 16-bit little-endian samples as a WAV file, with a clean header. */
export function wavOf(pcm: Uint8Array): Uint8Array {
  const n = pcm.length - (pcm.length % 2);
  const out = new Uint8Array(44 + n);
  const v = new DataView(out.buffer);
  const put = (o: number, s: string) => [...s].forEach((c, k) => (out[o + k] = c.charCodeAt(0)));
  put(0, 'RIFF');
  v.setUint32(4, 36 + n, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, WAV_RATE, true);
  v.setUint32(28, BYTES_PER_SECOND, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  put(36, 'data');
  v.setUint32(40, n, true);
  out.set(pcm.subarray(0, n), 44);
  return out;
}

/** Seconds of sound in raw 16 kHz mono 16-bit samples. */
export function pcmSeconds(pcm: Uint8Array): number {
  return pcm.length / BYTES_PER_SECOND;
}

/** Bytes of raw 16 kHz mono 16-bit samples in this many seconds. */
export function pcmBytes(seconds: number): number {
  return Math.ceil(seconds * BYTES_PER_SECOND);
}

/** Ogg Opus, as Telegram's sendVoice wants it (S3-T1): `OggS` first and an `OpusHead` in the first page. */
export function looksOggOpus(b: Uint8Array): boolean {
  if (!at(b, 0, 'OggS')) return false;
  const nseg = b[26] ?? 0;
  return at(b, 27 + nseg, 'OpusHead');
}
