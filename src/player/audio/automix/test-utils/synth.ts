/**
 * Synthetic music for the beat analysis tests: a kick drum on each beat, a
 * hi-hat on each off-beat and steady noise, at 11025 Hz. A small seeded
 * random source keeps every run the same.
 */

export const SR = 11025;

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A rough normal value from the uniform source. */
function gauss(r: () => number): number {
  return r() + r() + r() + r() - 2;
}

export interface SynthOptions {
  bpm: number;
  seconds: number;
  /** The first kick, in seconds. */
  first?: number;
  /** The noise level (0 to 1). */
  noise?: number;
  /** Silence before the music starts, in seconds. */
  leadIn?: number;
  /** The music fades to silence over its last seconds. */
  fadeOut?: number;
  hats?: boolean;
  seed?: number;
}

export function drumTrack(o: SynthOptions): Float32Array {
  const n = Math.round(o.seconds * SR);
  const y = new Float32Array(n);
  const r = random(o.seed ?? 1);
  const noise = o.noise ?? 0.02;
  for (let i = 0; i < n; i++) y[i] = noise * gauss(r);
  const period = 60 / o.bpm;
  const lead = o.leadIn ?? 0;
  for (let t = o.first ?? 0.3; t < o.seconds; t += period) {
    if (t < lead) continue;
    const i0 = Math.round(t * SR);
    const len = Math.min(Math.round(0.12 * SR), n - i0);
    let phase = 0;
    for (let k = 0; k < len; k++) {
      const f = 50 + 100 * Math.exp(-k / (0.02 * SR));
      phase += (2 * Math.PI * f) / SR;
      y[i0 + k] = (y[i0 + k] as number) + 0.8 * Math.sin(phase) * Math.exp(-k / (0.05 * SR));
    }
    if (o.hats === false) continue;
    const j0 = Math.round((t + period / 2) * SR);
    const hl = Math.min(Math.round(0.03 * SR), n - j0);
    for (let k = 0; k < hl; k++) y[j0 + k] = (y[j0 + k] as number) + 0.2 * gauss(r) * Math.exp(-k / (0.005 * SR));
  }
  if (o.fadeOut) {
    const from = o.seconds - o.fadeOut;
    for (let i = Math.round(from * SR); i < n; i++) y[i] = (y[i] as number) * Math.max(0, 1 - (i / SR - from) / o.fadeOut) ** 2;
  }
  return y;
}

export function noiseTrack(seconds: number, seed = 7): Float32Array {
  const r = random(seed);
  const y = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < y.length; i++) y[i] = 0.2 * gauss(r);
  return y;
}

/** A 16-bit mono WAV with a LIST chunk before the data, and a bogus data length, as the server streams it. */
export function wavBytes(samples: Float32Array, sampleRate = SR): Uint8Array {
  const list = new TextEncoder().encode('INFOISFT\u000e\u0000\u0000\u0000Lavf62.12.100\u0000');
  const header = 12 + 24 + 8 + list.length + 8;
  const out = new Uint8Array(header + samples.length * 2);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string) => {
    for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i);
  };
  tag(0, 'RIFF');
  v.setUint32(4, 0xffffffff, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, 'LIST');
  v.setUint32(40, list.length, true);
  out.set(list, 44);
  tag(44 + list.length, 'data');
  v.setUint32(48 + list.length, 0xffffffff, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(header + 2 * i, Math.max(-32768, Math.min(32767, Math.round((samples[i] as number) * 32767))), true);
  return out;
}
