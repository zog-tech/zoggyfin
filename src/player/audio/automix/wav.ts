/**
 * Reads the raw PCM WAV that the server makes for the beat analysis
 * (`pcm_s16le`, mono). The header is read chunk by chunk: the `data` chunk
 * is found by its id, never assumed at byte 44 (the server puts a LIST chunk
 * before it). A streamed WAV carries a length of 0xFFFFFFFF or a length of
 * the whole song while the body is cut short, so the data length is never
 * trusted: the samples run to the end of the bytes that came.
 *
 * Pure, so it is unit-tested.
 */

export interface Pcm {
  sampleRate: number;
  /** Mono samples, -1 to 1. Several channels are mixed down. */
  samples: Float32Array;
}

function ascii(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);
}

function u32(b: Uint8Array, at: number): number {
  return ((b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16) | ((b[at + 3] ?? 0) << 24)) >>> 0;
}

function u16(b: Uint8Array, at: number): number {
  return (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
}

/** Where the samples start and their format, or null for bytes that are not a 16-bit PCM WAV. */
export function wavHeader(b: Uint8Array): { dataStart: number; sampleRate: number; channels: number } | null {
  if (b.length < 12 || ascii(b, 0) !== 'RIFF' || ascii(b, 8) !== 'WAVE') return null;
  let at = 12;
  let fmt: { sampleRate: number; channels: number } | null = null;
  // A header longer than this is not a header.
  while (at + 8 <= b.length && at < 64 * 1024) {
    const id = ascii(b, at);
    const size = u32(b, at + 4);
    if (id === 'fmt ') {
      const format = u16(b, at + 8);
      const channels = u16(b, at + 10);
      const sampleRate = u32(b, at + 12);
      const bits = u16(b, at + 22);
      // 1: PCM; 0xFFFE: extensible (PCM in practice for this request).
      if ((format !== 1 && format !== 0xfffe) || bits !== 16 || channels < 1 || sampleRate < 4000) return null;
      fmt = { sampleRate, channels };
    } else if (id === 'data') {
      return fmt ? { dataStart: at + 8, ...fmt } : null;
    }
    // Chunks are padded to an even length.
    at += 8 + size + (size & 1);
  }
  return null;
}

/** The samples of a 16-bit PCM WAV, or null when the bytes are not one. Never throws. */
export function readWav(b: Uint8Array): Pcm | null {
  const h = wavHeader(b);
  if (!h) return null;
  const frameBytes = 2 * h.channels;
  const frames = Math.floor((b.length - h.dataStart) / frameBytes);
  if (frames <= 0) return null;
  const samples = new Float32Array(frames);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    const base = h.dataStart + i * frameBytes;
    for (let c = 0; c < h.channels; c++) sum += view.getInt16(base + 2 * c, true);
    samples[i] = sum / (32768 * h.channels);
  }
  return { sampleRate: h.sampleRate, samples };
}
