/** The beat analysis on synthetic drum tracks, the WAV reader and the FFT. */
import { analyseBeats } from '../beats';
import { createRealFft } from '../fft';
import { readWav, wavHeader } from '../wav';
import { drumTrack, noiseTrack, SR, wavBytes } from '../test-utils/synth';

describe('createRealFft', () => {
  it('finds the bin of a sine', () => {
    const fft = createRealFft(512);
    const x = new Float32Array(512);
    for (let i = 0; i < 512; i++) x[i] = Math.sin((2 * Math.PI * 20 * i) / 512);
    const out = new Float32Array(257);
    fft.magnitudes(x, out);
    let best = 0;
    for (let k = 0; k < out.length; k++) if ((out[k] as number) > (out[best] as number)) best = k;
    expect(best).toBe(20);
    expect(out[20]).toBeCloseTo(256, 0);
  });

  it('matches a plain DFT', () => {
    const fft = createRealFft(64);
    const x = new Float32Array(64);
    for (let i = 0; i < 64; i++) x[i] = Math.cos(i * 0.7) + 0.3 * Math.sin(i * 2.1) + (i % 5) / 10;
    const out = new Float32Array(33);
    fft.magnitudes(x, out);
    for (let k = 0; k <= 32; k++) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < 64; i++) {
        re += (x[i] as number) * Math.cos((-2 * Math.PI * k * i) / 64);
        im += (x[i] as number) * Math.sin((-2 * Math.PI * k * i) / 64);
      }
      expect(out[k]).toBeCloseTo(Math.hypot(re, im), 3);
    }
  });
});

describe('readWav', () => {
  it('finds the data chunk after a LIST chunk and ignores a bogus length', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 0.25]);
    const bytes = wavBytes(samples);
    expect(wavHeader(bytes)?.dataStart).toBeGreaterThan(44);
    const pcm = readWav(bytes);
    expect(pcm?.sampleRate).toBe(SR);
    expect(Array.from(pcm?.samples ?? []).map((v) => Math.round(v * 100) / 100)).toEqual([0, 0.5, -0.5, 0.25]);
  });

  it('reads a body that was cut in the middle of a sample', () => {
    const bytes = wavBytes(new Float32Array(10));
    expect(readWav(bytes.subarray(0, bytes.length - 1))?.samples.length).toBe(9);
  });

  it('gives null for bytes that are not a 16-bit PCM WAV', () => {
    expect(readWav(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(readWav(new TextEncoder().encode('<html>Not found</html>'))).toBeNull();
    const bytes = wavBytes(new Float32Array(4));
    bytes[34] = 24;
    expect(readWav(bytes)).toBeNull();
  });
});

/** The distance (s) from a grid point to the nearest kick, over the first beats of the grid. */
function kickError(firstBeat: number, period: number, bpm: number, first = 0.3): number {
  const kick = 60 / bpm;
  let worst = 0;
  // Every grid point must land on a kick, or (a grid at twice the tempo) every other one.
  const step = period < kick * 0.75 ? 2 : 1;
  for (let i = 0; i < 20; i += step) {
    const t = firstBeat + i * period;
    const k = Math.round((t - first) / kick);
    worst = Math.max(worst, Math.abs(t - (first + k * kick)));
  }
  return worst;
}

describe('analyseBeats', () => {
  // The octave rule: a tempo at half or twice the true one counts (the plan tries both),
  // and a grid over 180 BPM is always halved.
  it.each([70, 96, 120, 128, 140, 174])('finds %i BPM within 1 %% and the beat within 20 ms', async (bpm) => {
    const g = await analyseBeats(drumTrack({ bpm, seconds: 30, noise: 0.05 }), SR);
    expect(g).not.toBeNull();
    if (!g) return;
    const octave = Math.pow(2, Math.round(Math.log2(g.bpm / bpm)));
    expect([0.5, 1, 2]).toContain(octave);
    expect(Math.abs(g.bpm / octave / bpm - 1)).toBeLessThan(0.01);
    expect(kickError(g.firstBeat, g.period, bpm)).toBeLessThan(0.02);
    expect(g.confidence).toBeGreaterThan(0.6);
  });

  it('puts the beat on the kick, not on the hi-hat', async () => {
    const g = await analyseBeats(drumTrack({ bpm: 124, seconds: 30, first: 0.5 }), SR);
    expect(g && Math.abs(g.bpm - 124)).toBeLessThan(1.24);
    expect(g && kickError(g.firstBeat, g.period, 124, 0.5)).toBeLessThan(0.02);
  });

  it('gives a low confidence for noise', async () => {
    const g = await analyseBeats(noiseTrack(30), SR);
    expect(g?.confidence ?? 1).toBeLessThan(0.3);
  });

  it('finds the first sound after silence, and a fade-out', async () => {
    const g = await analyseBeats(drumTrack({ bpm: 120, seconds: 40, leadIn: 4, noise: 0, fadeOut: 10 }), SR);
    expect(g?.soundStart).toBeGreaterThan(3.9);
    expect(g?.soundStart).toBeLessThan(4.4);
    expect(g?.fadeStart).toBeGreaterThan(29);
    expect(g?.fadeStart).toBeLessThan(36);
    expect(g?.soundEnd).toBeGreaterThan(36);
  });

  it('gives null for a piece under 8 s, and stops when asked', async () => {
    expect(await analyseBeats(new Float32Array(SR * 5), SR)).toBeNull();
    let pauses = 0;
    const g = await analyseBeats(drumTrack({ bpm: 120, seconds: 20 }), SR, {
      sliceMs: 0,
      pause: async () => {
        pauses += 1;
      },
      stopped: () => pauses >= 2,
    });
    expect(g).toBeNull();
  });

  it('pauses between slices of work', async () => {
    let pauses = 0;
    await analyseBeats(drumTrack({ bpm: 120, seconds: 45 }), SR, {
      sliceMs: 0,
      pause: async () => {
        pauses += 1;
      },
    });
    expect(pauses).toBeGreaterThan(100);
  });

  it('reads a WAV of 45 s and analyses it', async () => {
    const pcm = readWav(wavBytes(drumTrack({ bpm: 128, seconds: 45 })));
    const g = pcm && (await analyseBeats(pcm.samples, pcm.sampleRate));
    expect(g && Math.abs(g.bpm - 128)).toBeLessThan(1.28);
  });
});
