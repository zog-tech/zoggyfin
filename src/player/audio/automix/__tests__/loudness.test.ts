/** The loudness envelope and its points: the quiet tail and the full start. */
import { analyseBeats } from '../beats';
import { FRAME_S, loudnessEnvelope, loudnessPoints, loudnessPointsOf, QUIET_DB, referenceLevel } from '../loudness';
import { drumTrack, SR } from '../test-utils/synth';

/** Steady noise at `gain` for `seconds`. */
function tone(seconds: number, gain: number): Float32Array {
  const y = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < y.length; i++) y[i] = gain * Math.sin((2 * Math.PI * 220 * i) / SR);
  return y;
}

function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe('loudness', () => {
  it('gives one level per 100 ms frame', () => {
    const db = loudnessEnvelope(tone(2, 0.5), SR);
    expect(db).toHaveLength(Math.round(2 / FRAME_S));
    // A sine at 0.5: power 0.125, about -9 dB.
    expect(db[5]).toBeCloseTo(10 * Math.log10(0.125), 0);
  });

  it('takes the median of the loud frames, not of the silence', () => {
    const db = loudnessEnvelope(join(tone(10, 0.5), new Float32Array(30 * SR)), SR);
    expect(referenceLevel(db)).toBeCloseTo(10 * Math.log10(0.125), 0);
    expect(referenceLevel(loudnessEnvelope(new Float32Array(SR * 5), SR))).toBeNull();
  });

  it('finds where a fade-out gets quiet', () => {
    // 45 s of drums, the last 12 s fade to silence (amplitude squared).
    const p = loudnessPoints(drumTrack({ bpm: 120, seconds: 45, fadeOut: 12 }), SR);
    // The level is 14 dB down when (1 - x)^2 = 10^(-14/20): x about 0.55, so about 6.6 s into the fade.
    expect(p.quietStart).toBeGreaterThan(33 + 5);
    expect(p.quietStart).toBeLessThan(33 + 8.5);
    expect(p.fullStart).toBeLessThan(0.5);
  });

  it('finds trailing silence after loud music', () => {
    const p = loudnessPoints(join(drumTrack({ bpm: 100, seconds: 38 }), new Float32Array(7 * SR)), SR);
    expect(p.quietStart).toBeGreaterThanOrEqual(38);
    expect(p.quietStart).toBeLessThan(39);
  });

  it('skips a silent or very quiet lead-in, and keeps a soft one', () => {
    const silent = loudnessPoints(drumTrack({ bpm: 120, seconds: 30, leadIn: 6, first: 6, noise: 0 }), SR);
    expect(silent.fullStart).toBeGreaterThan(5.4);
    expect(silent.fullStart).toBeLessThanOrEqual(6);
    // 20 dB under the music: very quiet.
    const quiet = loudnessPoints(join(tone(5, 0.05), tone(25, 0.5)), SR);
    expect(quiet.fullStart).toBeGreaterThan(4.5);
    expect(quiet.fullStart).toBeLessThanOrEqual(5);
    // 6 dB under the music: a soft intro, kept.
    expect(loudnessPoints(join(tone(5, 0.25), tone(25, 0.5)), SR).fullStart).toBe(0);
  });

  it('finds no quiet tail when the music is loud to the end', () => {
    const p = loudnessPoints(drumTrack({ bpm: 128, seconds: 45 }), SR);
    expect(p.quietStart).toBeCloseTo(45, 0);
    // A quiet bridge in the middle is not a tail.
    const bridge = loudnessPoints(join(tone(15, 0.5), tone(10, 0.02), tone(20, 0.5)), SR);
    expect(bridge.quietStart).toBeCloseTo(45, 0);
  });

  it('gives the whole piece for silence, and is in the beat grid', async () => {
    expect(loudnessPointsOf(new Float32Array(100).fill(-120))).toEqual({ quietStart: 10, fullStart: 0 });
    const g = await analyseBeats(join(drumTrack({ bpm: 120, seconds: 30 }), new Float32Array(10 * SR)), SR);
    expect(g?.quietStart).toBeGreaterThanOrEqual(30);
    expect(g?.quietStart).toBeLessThan(31);
    expect(QUIET_DB).toBe(14);
  });
});
