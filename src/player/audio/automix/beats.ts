/**
 * Finds the tempo and the beat grid of a short piece of a song (about 45 s
 * of 11025 Hz mono PCM), for "Auto mix" (`plan.ts`).
 *
 * The method:
 * 1. Onset strength: a short-time FFT (frame about 46 ms, hop about 11.6 ms),
 *    magnitudes summed into 36 log-spaced bands from 30 Hz to 5 kHz, log
 *    compressed; the onset strength is the positive change per band (spectral
 *    flux), less its local mean over 0.8 s. A second envelope holds only the
 *    bands under 150 Hz (kick drum, bass).
 * 2. Tempo candidates: the strongest peaks of the autocorrelation of the
 *    onset strength between 60 and 200 BPM.
 * 3. Beat grid: for each candidate, a comb of evenly spaced points is fitted
 *    to the onset strength (the period ±4 %, every phase), first coarse, then
 *    fine. The piece is short and most songs keep one tempo, so one grid (a
 *    first beat and a period) is the model; the fit gives the tempo to well
 *    under 1 %. The candidate with the best grid wins, weighted by a
 *    log-normal prior around 120 BPM (one octave wide).
 * 4. Octave and off-beat: a grid over 180 BPM is halved; a grid whose
 *    half-beats are as strong as its beats is doubled (when it stays at
 *    180 BPM or under). Between a grid and the same grid half a beat later,
 *    the one whose points carry more low-band onsets wins: the kick drum
 *    marks the beat, the hi-hat the off-beat.
 * 5. Confidence (0 to 1): how much stronger the onsets on the grid are than
 *    the average, times the share of grid beats that land on an onset, times
 *    how steady the grid stays from one part of the piece to the next. It
 *    drops by up to half when the beat is hardly stronger than its off-beat.
 * 6. Sound: the first and the last time with sound (40 dB under the loud
 *    part), and `fadeStart`, from where the sound stays 6 dB or more under
 *    its usual level up to its end (a fade-out or a quiet ending).
 * 7. Loudness (`loudness.ts`): where the piece's quiet tail starts and where
 *    its full part starts (14 dB under the loud frames' median).
 *
 * The work is split into slices of about 8 ms with `pause()` between them,
 * so a slow phone keeps its UI responsive. Times are seconds from the start of the piece.
 *
 * Pure, so it is unit-tested.
 */
import { createRealFft } from './fft';
import { loudnessPoints } from './loudness';

export interface BeatGrid {
  /** Beats per minute: 60 / period. */
  bpm: number;
  /** Seconds between beats. */
  period: number;
  /** The first beat of the grid, at or after 0 (seconds into the piece). */
  firstBeat: number;
  /** 0 (no beat found) to 1 (a clear, steady beat). */
  confidence: number;
  /** The first and last time with sound. */
  soundStart: number;
  soundEnd: number;
  /** From here to `soundEnd` the sound stays well under its usual level (equal to `soundEnd` when it does not fade). */
  fadeStart: number;
  /** From here to the end the level stays quiet (`loudness.ts`); the length when it is loud to the end. */
  quietStart: number;
  /** The first time the level is full (`loudness.ts`). */
  fullStart: number;
  /** The length of the piece, in seconds. */
  length: number;
}

export interface AnalyseOptions {
  /** Called between slices of work; resolve to go on. Default: no pause. */
  pause?: () => Promise<void>;
  /** Stops the work early (a stale analysis); the result is then null. */
  stopped?: () => boolean;
  /** The length of a slice of work, in ms (default 8). */
  sliceMs?: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** Ends a slice of work when its time is used up: pauses, then says whether to stop. */
class Slicer {
  private last = nowMs();
  private readonly ms: number;

  constructor(private readonly opts: AnalyseOptions) {
    this.ms = opts.sliceMs ?? 8;
  }

  /** True when the work must stop. */
  async step(): Promise<boolean> {
    if (nowMs() - this.last < this.ms) return false;
    if (this.opts.pause) await this.opts.pause();
    this.last = nowMs();
    return this.opts.stopped?.() === true;
  }
}

const MIN_BPM = 60;
const MAX_BPM = 200;
/** A grid faster than this is taken at half the speed. */
const FOLD_BPM = 180;
const PRIOR_BPM = 120;
/** Tempo candidates fitted per piece. */
const CANDIDATES = 4;
/** The low band (kick drum, bass) ends here, in Hz. */
const LOW_HZ = 150;
/**
 * The onset strength peaks a little before the attack: the front edge of the
 * frame reaches the attack before the frame's centre does, and the log makes
 * that first part count. Measured on synthetic kick tracks; the grid is
 * moved later by this many hops.
 */
const ONSET_LEAD_HOPS = 1;

/** A Hann window. */
function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

function nextPow2(x: number): number {
  let p = 1;
  while (p < x) p <<= 1;
  return p;
}

/** The flux less its local mean (about 0.8 s), rectified: what stands out is an onset. */
function detrend(flux: Float32Array, half: number): Float32Array {
  const frames = flux.length;
  const env = new Float32Array(frames);
  let sum = 0;
  let count = 0;
  let lo = 0;
  let hi = -1;
  for (let t = 0; t < frames; t++) {
    while (hi < Math.min(frames - 1, t + half)) {
      hi += 1;
      sum += flux[hi] as number;
      count += 1;
    }
    while (lo < t - half) {
      sum -= flux[lo] as number;
      count -= 1;
      lo += 1;
    }
    const v = (flux[t] as number) - sum / count;
    env[t] = v > 0 ? v : 0;
  }
  return env;
}

interface Envelopes {
  /** All bands. */
  full: Float32Array;
  /** Bands under `LOW_HZ`. */
  low: Float32Array;
}

/** The onset strength envelopes, one value per hop. */
async function onsetEnvelopes(samples: Float32Array, sr: number, hop: number, slicer: Slicer): Promise<Envelopes | null> {
  const n = nextPow2(sr * 0.0464);
  const fft = createRealFft(n);
  const win = hann(n);
  const bins = n / 2 + 1;
  const bandCount = 36;
  const lo = 30;
  const hi = Math.min(5000, (sr / 2) * 0.95);
  const bandOf = new Int16Array(bins).fill(-1);
  for (let k = 1; k < bins; k++) {
    const f = (k * sr) / n;
    if (f < lo || f >= hi) continue;
    bandOf[k] = Math.min(bandCount - 1, Math.floor((Math.log(f / lo) / Math.log(hi / lo)) * bandCount));
  }
  const lowBands = Math.max(1, Math.ceil((Math.log(LOW_HZ / lo) / Math.log(hi / lo)) * bandCount));
  const frames = Math.floor(samples.length / hop) + 1;
  const flux = new Float32Array(frames);
  const lowFlux = new Float32Array(frames);
  const frame = new Float32Array(n);
  const mags = new Float32Array(bins);
  let prev = new Float32Array(bandCount);
  let cur = new Float32Array(bandCount);
  for (let t = 0; t < frames; t++) {
    if (await slicer.step()) return null;
    const start = t * hop - n / 2;
    for (let i = 0; i < n; i++) {
      const j = start + i;
      frame[i] = j >= 0 && j < samples.length ? (samples[j] as number) * (win[i] as number) : 0;
    }
    fft.magnitudes(frame, mags);
    cur.fill(0);
    for (let k = 1; k < bins; k++) {
      const b = bandOf[k] as number;
      if (b >= 0) cur[b] = (cur[b] as number) + (mags[k] as number);
    }
    let f = 0;
    let fl = 0;
    for (let b = 0; b < bandCount; b++) {
      const v = Math.log1p(20 * (cur[b] as number));
      cur[b] = v;
      if (t > 0) {
        const d = v - (prev[b] as number);
        if (d > 0) {
          f += d;
          if (b < lowBands) fl += d;
        }
      }
    }
    flux[t] = f;
    lowFlux[t] = fl;
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  const half = Math.max(1, Math.round((0.4 * sr) / hop));
  return { full: detrend(flux, half), low: detrend(lowFlux, half) };
}

/** Linear interpolation of `a` at a fractional index (0 outside). */
function at(a: Float32Array, x: number): number {
  if (x < 0 || x > a.length - 1) return 0;
  const i = Math.floor(x);
  const f = x - i;
  const v0 = a[i] as number;
  return f > 0 ? v0 + f * ((a[i + 1] ?? v0) - v0) : v0;
}

/** The mean onset strength on a grid (period and phase in frames), between frames `from` and `to`. */
function combScore(env: Float32Array, period: number, phase: number, from = 0, to = env.length - 1): number {
  let s = 0;
  let n = 0;
  let x = phase;
  if (x < from) x += Math.ceil((from - x) / period) * period;
  for (; x <= to; x += period) {
    s += at(env, x);
    n += 1;
  }
  return n ? s / n : 0;
}

function prior(bpm: number): number {
  const z = Math.log2(bpm / PRIOR_BPM);
  return Math.exp(-0.5 * z * z);
}

/** The strongest autocorrelation peaks (lags in frames, between frames), best first. */
async function tempoLags(env: Float32Array, hopSec: number, slicer: Slicer): Promise<number[] | null> {
  const minLag = Math.max(2, Math.floor(60 / MAX_BPM / hopSec));
  const maxLag = Math.ceil(60 / MIN_BPM / hopSec);
  if (env.length < maxLag * 4) return [];
  let mean = 0;
  for (let i = 0; i < env.length; i++) mean += env[i] as number;
  mean /= env.length;
  const ac = new Float64Array(maxLag + 2);
  for (let l = minLag - 1; l <= maxLag + 1; l++) {
    if (await slicer.step()) return null;
    let s = 0;
    for (let t = 0; t + l < env.length; t++) s += ((env[t] as number) - mean) * ((env[t + l] as number) - mean);
    ac[l] = s / (env.length - l);
  }
  const peaks: { lag: number; score: number }[] = [];
  for (let l = minLag; l <= maxLag; l++) {
    const a = ac[l] as number;
    if (a <= 0 || a < (ac[l - 1] as number) || a < (ac[l + 1] as number)) continue;
    const y0 = ac[l - 1] as number;
    const y2 = ac[l + 1] as number;
    const d = y0 - 2 * a + y2;
    const shift = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / d)) : 0;
    peaks.push({ lag: l + shift, score: a });
  }
  peaks.sort((x, y) => y.score - x.score);
  return peaks.slice(0, CANDIDATES).map((p) => p.lag);
}

interface Grid {
  period: number;
  phase: number;
  score: number;
}

/** Fits a grid (period, phase in frames) near `lag`: coarse, then fine. */
async function fitGrid(env: Float32Array, lag: number, slicer: Slicer): Promise<Grid | null> {
  let best: Grid = { period: lag, phase: 0, score: -1 };
  for (let d = -0.04; d <= 0.04 + 1e-9; d += 0.002) {
    if (await slicer.step()) return null;
    const period = lag * (1 + d);
    for (let phase = 0; phase < period; phase += 1) {
      const score = combScore(env, period, phase);
      if (score > best.score) best = { period, phase, score };
    }
  }
  const p0 = best.period;
  const f0 = best.phase;
  for (let d = -0.003; d <= 0.003 + 1e-9; d += 0.0001) {
    if (await slicer.step()) return null;
    const period = p0 * (1 + d);
    for (let phase = f0 - 1.25; phase <= f0 + 1.25 + 1e-9; phase += 0.05) {
      const score = combScore(env, period, phase);
      if (score > best.score) best = { period, phase, score };
    }
  }
  return best;
}

function meanOf(env: Float32Array): number {
  let mean = 0;
  for (let i = 0; i < env.length; i++) mean += env[i] as number;
  return mean / (env.length || 1);
}

/** Contrast: how much stronger the onsets on the grid are than the average. */
function contrastOf(env: Float32Array, g: Grid, mean: number): number {
  return g.score > 0 ? Math.max(0, (g.score - mean) / g.score) : 0;
}

/**
 * How well a grid fits the metre, against the average: its points, plus half
 * of its half-beats, less its third-beats. The right tempo has eighth notes
 * between its beats. A grid at 2/3 of the tempo hits the beats and the
 * off-beats in turn and has the other beats at its thirds; a grid at 3/2 of
 * the tempo misses every other beat.
 */
function metreScore(env: Float32Array, g: Grid, mean: number): number {
  if (mean <= 0) return 0;
  const half = combScore(env, g.period, g.phase + g.period / 2);
  const thirds = (combScore(env, g.period, g.phase + g.period / 3) + combScore(env, g.period, g.phase + (2 * g.period) / 3)) / 2;
  return Math.max(0, g.score + 0.5 * half - thirds) / mean;
}

/** The share of grid beats (inside the sound) that land on an onset. */
function hitShare(env: Float32Array, g: Grid, from: number, to: number): number {
  let beats = 0;
  let hits = 0;
  const reach = Math.max(1, g.period * 0.06);
  for (let x = g.phase; x <= env.length - 1; x += g.period) {
    if (x < from || x > to) continue;
    beats += 1;
    let peak = 0;
    for (let i = Math.ceil(x - reach); i <= Math.floor(x + reach); i++) peak = Math.max(peak, env[i] ?? 0);
    let local = 0;
    let n = 0;
    for (let i = Math.ceil(x - g.period / 2); i < x + g.period / 2; i++) {
      if (i < 0 || i >= env.length) continue;
      local += env[i] as number;
      n += 1;
    }
    if (n && peak > 2 * (local / n)) hits += 1;
  }
  return beats ? hits / beats : 0;
}

/**
 * How steady the grid is: the best phase of each run of 8 beats, against
 * the grid. A wrong tempo or a tempo that drifts moves it; a steady beat
 * keeps it within a few milliseconds. 1 is steady, 0 is not.
 */
async function steadiness(env: Float32Array, g: Grid, from: number, to: number, hopSec: number, slicer: Slicer): Promise<number | null> {
  const span = g.period * 8;
  const shifts: number[] = [];
  const reach = g.period / 4;
  for (let a = Math.max(0, from); a + span <= Math.min(env.length - 1, to) + 1e-9; a += span) {
    if (await slicer.step()) return null;
    let best = 0;
    let bestScore = -1;
    for (let d = -reach; d <= reach; d += 0.25) {
      const s = combScore(env, g.period, g.phase + d, a, a + span);
      if (s > bestScore) {
        bestScore = s;
        best = d;
      }
    }
    if (bestScore > 0) shifts.push(best * hopSec);
  }
  if (shifts.length < 2) return 0.5;
  const mean = shifts.reduce((x, y) => x + y, 0) / shifts.length;
  const sd = Math.sqrt(shifts.reduce((x, y) => x + (y - mean) * (y - mean), 0) / shifts.length);
  return Math.exp(-0.5 * (sd / 0.025) * (sd / 0.025));
}

/** Sound start and end, and where a fade-out begins (seconds). */
function soundSpan(samples: Float32Array, sr: number): { soundStart: number; soundEnd: number; fadeStart: number } {
  const block = Math.max(64, Math.round(sr * 0.0464));
  const count = Math.floor(samples.length / block);
  const length = samples.length / sr;
  if (count < 4) return { soundStart: 0, soundEnd: length, fadeStart: length };
  const db = new Float32Array(count);
  for (let b = 0; b < count; b++) {
    let s = 0;
    for (let i = b * block; i < (b + 1) * block; i++) {
      const v = samples[i] as number;
      s += v * v;
    }
    db[b] = 10 * Math.log10(s / block + 1e-12);
  }
  const sorted = Array.from(db).sort((x, y) => x - y);
  const loud = sorted[Math.floor(sorted.length * 0.9)] as number;
  const threshold = Math.max(loud - 40, -70);
  let first = -1;
  let last = -1;
  for (let b = 0; b < count; b++) {
    if ((db[b] as number) > threshold) {
      if (first < 0) first = b;
      last = b;
    }
  }
  if (first < 0) return { soundStart: length, soundEnd: length, fadeStart: length };
  const soundStart = (first * block) / sr;
  const soundEnd = ((last + 1) * block) / sr;
  // The level over about 1 s, and the usual level of the part with sound.
  const span = Math.max(1, Math.round(sr / block));
  const smooth = new Float32Array(count);
  for (let b = 0; b < count; b++) {
    let p = 0;
    let n = 0;
    for (let i = Math.max(0, b - (span >> 1)); i <= Math.min(count - 1, b + (span >> 1)); i++) {
      p += Math.pow(10, (db[i] as number) / 10);
      n += 1;
    }
    smooth[b] = 10 * Math.log10(p / n + 1e-12);
  }
  const body = Array.from(smooth.subarray(first, last + 1)).sort((x, y) => x - y);
  const usual = body[Math.floor(body.length * 0.5)] as number;
  let fadeBlock = last + 1;
  for (let b = last; b >= first; b--) {
    if ((smooth[b] as number) >= usual - 6) break;
    fadeBlock = b;
  }
  const fadeStart = Math.min(soundEnd, (fadeBlock * block) / sr);
  return { soundStart, soundEnd, fadeStart };
}

/**
 * The grid against the grid half a beat later. `offFirst`: the later one
 * carries clearly more low-band onsets (the kick drum marks the beat).
 * `best`: how much stronger the beat is than its off-beat, low band or all
 * bands, whichever is clearer.
 */
function beatRatios(full: Float32Array, low: Float32Array, period: number, phase: number): { offFirst: boolean; best: number } {
  const onLow = combScore(low, period, phase);
  const offLow = combScore(low, period, phase + period / 2);
  const offFirst = offLow > onLow * 1.15;
  const lowRatio = Math.max(onLow, offLow) / Math.max(1e-9, Math.min(onLow, offLow));
  const onFull = combScore(full, period, phase);
  const offFull = combScore(full, period, phase + period / 2);
  const fullRatio = (offFirst ? offFull : onFull) / Math.max(1e-9, offFirst ? onFull : offFull);
  return { offFirst, best: Math.max(lowRatio, fullRatio) };
}

/**
 * Analyses a piece of a song. Null when the piece is too short (under 8 s)
 * or the work was stopped. A piece with no beat gives a grid with a low
 * confidence, never an error.
 */
export async function analyseBeats(samples: Float32Array, sampleRate: number, opts: AnalyseOptions = {}): Promise<BeatGrid | null> {
  const length = samples.length / sampleRate;
  if (length < 8) return null;
  const hop = Math.max(16, Math.round((sampleRate * 128) / 11025));
  const hopSec = hop / sampleRate;
  const sound = { ...soundSpan(samples, sampleRate), ...loudnessPoints(samples, sampleRate) };
  const slicer = new Slicer(opts);
  const envs = await onsetEnvelopes(samples, sampleRate, hop, slicer);
  if (!envs) return null;
  const { full, low } = envs;
  const from = sound.soundStart / hopSec;
  const to = sound.soundEnd / hopSec;
  const none: BeatGrid = { bpm: PRIOR_BPM, period: 60 / PRIOR_BPM, firstBeat: 0, confidence: 0, length, ...sound };
  const mean = meanOf(full);
  let best: { grid: Grid; quality: number; confidence: number } | null = null;
  const lags = await tempoLags(full, hopSec, slicer);
  if (!lags) return null;
  for (const lag of lags) {
    const grid = await fitGrid(full, lag, slicer);
    if (!grid) return null;
    const steady = await steadiness(full, grid, from, to, hopSec, slicer);
    if (steady === null) return null;
    const kept = hitShare(full, grid, from, to) * steady;
    const confidence = contrastOf(full, grid, mean) * kept;
    const quality = metreScore(full, grid, mean) * kept * prior(60 / (grid.period * hopSec));
    if (!best || quality > best.quality) best = { grid, quality, confidence };
  }
  if (!best) return none;
  let { period, phase } = best.grid;
  // Very fast: half the speed, on the grid points with the stronger kick.
  if (60 / (period * hopSec) > FOLD_BPM) {
    const alt = phase + period;
    period *= 2;
    const a = combScore(low, period, phase) + 0.25 * combScore(full, period, phase);
    const b = combScore(low, period, alt) + 0.25 * combScore(full, period, alt);
    if (b > a) phase = alt;
  }
  // Beat or off-beat: the kick drum marks the beat.
  let ratios = beatRatios(full, low, period, phase);
  // Half-beats as strong as the beats are beats too: twice the tempo, when it stays in range.
  if (ratios.best < 1.15 && 120 / (period * hopSec) <= FOLD_BPM) {
    period /= 2;
    ratios = beatRatios(full, low, period, phase);
  }
  if (ratios.offFirst) phase += period / 2;
  const sec = period * hopSec;
  let firstBeat = (phase + ONSET_LEAD_HOPS) * hopSec;
  while (firstBeat >= sec) firstBeat -= sec;
  while (firstBeat < 0) firstBeat += sec;
  // A beat that is hardly stronger than its off-beat may be the off-beat: a mix on it is half a beat out.
  const sure = Math.max(0, Math.min(1, (ratios.best - 1.05) / 0.25));
  const confidence = Math.max(0, Math.min(1, best.confidence * (0.5 + 0.5 * sure)));
  return { bpm: 60 / sec, period: sec, firstBeat, confidence, length, ...sound };
}
