/**
 * "Auto mix": the plan for one change of song. Every plan follows the music
 * (`loudness.ts`): the overlap ends before the current song's quiet tail,
 * and the next song starts at its first full part, after a quiet lead-in.
 *
 * Three kinds:
 * - `beat`: the tempos are close. The next song starts on a beat of the
 *   current one, at the current song's tempo, and the volumes cross over a
 *   whole number of beats. The mixer's beat lock keeps the beats together.
 * - `phase`: both beats are clear, but the tempos are too far apart for a
 *   speed change. The next song starts at rate 1 with its first strong beat
 *   on a beat of the current song, and the overlap is short (2 to 4 beats),
 *   so the two grids do not drift apart audibly. With a clear beat only in
 *   the current song, the next song's full start goes on one of its beats.
 * - `plain`: the plain crossfade (`crossfade.ts`), with a `reason`. When the
 *   pieces are known it has `points`: the overlap starts at a time from the
 *   music and the next song starts at an offset (on its first beat when its
 *   grid is clear). Without points the mixer starts it by the clock.
 *
 * Rules:
 * - A beat needs a confidence of `MIN_CONFIDENCE` or more.
 * - Beat: the tempos within `MAX_TEMPO_DIFF` (8 %), after the next song's
 *   tempo is doubled or halved where that brings it closer. The overlap is
 *   32, 16, 8 or 4 beats of the current song: the longest that fits the
 *   crossfade length (at most a quarter of the song, as in `fadeLength`).
 *   The next song plays at `rate` during the overlap; the mixer brings it
 *   back to 1 afterwards.
 * - Phase: 4, 3 or 2 beats of the current song, the longest that fits the
 *   crossfade length and keeps the grids' drift over the overlap within
 *   `PHASE_DRIFT_S` (2 beats at least).
 * - The end: the overlap ends (on a beat, for beat and phase) before the
 *   current song's quiet tail and its last sound, and it starts at the latest
 *   where the current song begins to fade out. It never skips more than
 *   `MAX_TAIL_SKIP_S` of the current song's end, unless that end is silent.
 *   Beat and phase never start outside the analysed end piece.
 * - The start: the next song starts at its full part (at most
 *   `MAX_LEAD_SKIP_S` in), on its first beat there when its grid is clear.
 * - At another playback speed than 1 there is no mix (plain, no points).
 *
 * Pure, so it is unit-tested.
 */
import { fadeLength } from '../crossfade';
import type { BeatGrid } from './beats';

/** A beat grid of one piece of a song, in song time (seconds). */
export interface PieceBeats {
  /** Where the analysed piece starts and ends in the song. */
  from: number;
  to: number;
  bpm: number;
  period: number;
  /** One beat of the grid. */
  beat: number;
  confidence: number;
  soundStart: number;
  soundEnd: number;
  fadeStart: number;
  /** From here to the piece's end the level stays quiet; `to` when it is loud to the end. */
  quietStart: number;
  /** The first time the level is full. */
  fullStart: number;
}

/** A grid from `analyseBeats` for a piece that starts at `from` seconds into the song. */
export function pieceOf(g: BeatGrid, from: number): PieceBeats {
  return {
    from,
    to: from + g.length,
    bpm: g.bpm,
    period: g.period,
    beat: from + g.firstBeat,
    confidence: g.confidence,
    soundStart: from + g.soundStart,
    soundEnd: from + g.soundEnd,
    fadeStart: from + g.fadeStart,
    quietStart: from + g.quietStart,
    fullStart: from + g.fullStart,
  };
}

/** 0.5 let a 3:2 tempo error on swing music and a half-beat grid error through; 0.7 stops both. */
export const MIN_CONFIDENCE = 0.7;
export const MAX_TEMPO_DIFF = 0.08;
const BEAT_CHOICES = [32, 16, 8, 4] as const;
const PHASE_CHOICES = [4, 3, 2] as const;
/** A phase mix keeps the drift of the two grids over its overlap within this (seconds). */
export const PHASE_DRIFT_S = 0.3;
/** The current song's grid must hold this long before the overlap starts. */
const GRID_MARGIN_S = 1;
/** The overlap ends this long before the current song's file ends, at least. */
const END_MARGIN_S = 0.25;
/** At most this much of the current song's end (with sound) is skipped. */
export const MAX_TAIL_SKIP_S = 20;
/** The next song starts at most this far in. */
export const MAX_LEAD_SKIP_S = 15;
/** The next song's start may be this much before its full point, to keep a beat's attack. */
const ATTACK_S = 0.02;

export type PlainReason = 'no-beats' | 'confidence' | 'tempo' | 'speed' | 'too-short' | 'no-room' | 'late';

export interface BeatPlan {
  kind: 'beat';
  /** The current song's position when the overlap starts: a beat. */
  startA: number;
  /** The next song's position at that moment: a beat. */
  startB: number;
  /** The overlap in beats of the current song, and in seconds. */
  beats: number;
  seconds: number;
  /** The next song's rate during the overlap. */
  rate: number;
  /** The beat grid of each song: one beat and the period, the next song's in its own seconds (after ×2 or ÷2). */
  beatA: number;
  periodA: number;
  beatB: number;
  periodB: number;
  /** The tempos found, for the log. */
  bpmA: number;
  bpmB: number;
}

export interface PhasePlan {
  kind: 'phase';
  /** The current song's position when the overlap starts: a beat. */
  startA: number;
  /** The next song's position at that moment: its first strong beat (its full start when `align` is `a`). */
  startB: number;
  /** The overlap in beats of the current song, and in seconds. */
  beats: number;
  seconds: number;
  periodA: number;
  /** `both`: a beat of each song; `a`: only the current song's beat is clear. */
  align: 'both' | 'a';
  bpmA: number;
  bpmB: number | null;
}

/** Where a plain crossfade starts in the current song, where the next song starts, and how long it is. */
export interface MixPoints {
  startA: number;
  startB: number;
  seconds: number;
}

export interface PlainPlan {
  kind: 'plain';
  reason: PlainReason;
  /** From the music; none means the clock (the last `seconds` of the song, the next song from its start). */
  points?: MixPoints;
}

export type MixPlan = BeatPlan | PhasePlan | PlainPlan;

export interface MixOptions {
  /** The crossfade setting, in seconds. */
  seconds: number;
  /** The current song's length, in seconds. */
  durationA: number;
  /** The playback speed. */
  speed: number;
}

/** The first beat of a grid at or after `t`. */
function beatAtOrAfter(beat: number, period: number, t: number): number {
  return beat + Math.ceil((t - beat) / period - 1e-9) * period;
}

/** The last beat of a grid at or before `t`. */
function beatAtOrBefore(beat: number, period: number, t: number): number {
  return beat + Math.floor((t - beat) / period + 1e-9) * period;
}

function confident(p: PieceBeats | null): p is PieceBeats {
  return !!p && p.confidence >= MIN_CONFIDENCE;
}

/**
 * The latest end of the overlap in the current song: before its quiet tail,
 * by its fade-out plus the overlap, never more than `MAX_TAIL_SKIP_S` before
 * its end, and always before its last sound and its file's end.
 */
export function endTarget(a: PieceBeats | null, seconds: number, durationA: number): number {
  const fileEnd = durationA - END_MARGIN_S;
  if (!a) return fileEnd;
  const hard = Math.min(a.soundEnd, a.to, fileEnd);
  const music = Math.min(a.quietStart, a.fadeStart + seconds);
  return Math.min(hard, Math.max(music, durationA - MAX_TAIL_SKIP_S));
}

/** Where the next song's full part starts: after its first sound, at most `MAX_LEAD_SKIP_S` in. */
function fullPoint(b: PieceBeats): number {
  return Math.max(b.from, Math.min(Math.max(b.soundStart, b.fullStart), b.from + MAX_LEAD_SKIP_S));
}

/** Where the next song starts: its full part, on its first beat there when the grid is clear. */
export function startPoint(b: PieceBeats | null): number {
  if (!b) return 0;
  const full = fullPoint(b);
  if (!confident(b)) return full;
  const beat = beatAtOrAfter(b.beat, b.period, Math.max(b.from, full - ATTACK_S));
  return beat < b.to ? beat : full;
}

/** A plain crossfade, with points from the music when there are pieces. */
function plainAt(reason: PlainReason, a: PieceBeats | null, b: PieceBeats | null, o: MixOptions): PlainPlan {
  const seconds = fadeLength(o.seconds, o.durationA);
  if ((!a && !b) || seconds <= 0) return { kind: 'plain', reason };
  const startA = Math.max(0, endTarget(a, seconds, o.durationA) - seconds);
  return { kind: 'plain', reason, points: { startA, startB: startPoint(b), seconds } };
}

/** The next song's tempo factor (×2, ÷2 or 1) that brings it closest to the current one. */
function tempoFactor(a: PieceBeats, b: PieceBeats): number {
  let factor = 1;
  for (const f of [2, 0.5]) if (Math.abs(Math.log((b.bpm * f) / a.bpm)) < Math.abs(Math.log((b.bpm * factor) / a.bpm))) factor = f;
  return factor;
}

function beatPlan(a: PieceBeats, b: PieceBeats, o: MixOptions, factor: number): BeatPlan | PlainReason {
  const rate = a.bpm / (b.bpm * factor);
  const periodB = b.period / factor;
  const room = fadeLength(o.seconds, o.durationA);
  const beats = BEAT_CHOICES.find((n) => n * a.period <= room + 1e-6);
  if (!beats) return 'too-short';
  const seconds = beats * a.period;
  const endA = beatAtOrBefore(a.beat, a.period, endTarget(a, seconds, o.durationA));
  const startA = endA - seconds;
  if (startA < a.from + GRID_MARGIN_S || startA < a.soundStart) return 'no-room';
  const startB = beatAtOrAfter(b.beat, periodB, Math.max(b.from, fullPoint(b) - ATTACK_S));
  // The next song's grid must cover the overlap.
  if (startB + seconds * rate > b.to) return 'no-room';
  return { kind: 'beat', startA, startB, beats, seconds, rate, beatA: a.beat, periodA: a.period, beatB: b.beat, periodB, bpmA: a.bpm, bpmB: b.bpm };
}

/** A phase mix. `b` is null when its grid is not clear: its full start goes on the beat. */
function phasePlan(a: PieceBeats, b: PieceBeats | null, bAny: PieceBeats | null, o: MixOptions): PhasePlan | PlainReason {
  const room = fadeLength(o.seconds, o.durationA);
  // How far the grids drift apart per second of overlap (unknown without a grid for the next song: none).
  const drift = b ? Math.abs(1 - a.period / (b.period / tempoFactor(a, b))) : 0;
  const fits = PHASE_CHOICES.filter((n) => n * a.period <= room + 1e-6);
  if (!fits.length) return 'too-short';
  const beats = fits.find((n) => n * a.period * drift <= PHASE_DRIFT_S) ?? (fits[fits.length - 1] as number);
  const seconds = beats * a.period;
  const endA = beatAtOrBefore(a.beat, a.period, endTarget(a, seconds, o.durationA));
  const startA = endA - seconds;
  if (startA < a.from + GRID_MARGIN_S || startA < a.soundStart) return 'no-room';
  const startB = startPoint(b ?? bAny);
  if (bAny && startB >= bAny.to) return 'no-room';
  return { kind: 'phase', startA, startB, beats, seconds, periodA: a.period, align: b ? 'both' : 'a', bpmA: a.bpm, bpmB: b ? b.bpm : null };
}

/** The plan for the change from the current song (`a`: its end piece) to the next one (`b`: its start piece). */
export function planMix(a: PieceBeats | null, b: PieceBeats | null, o: MixOptions): MixPlan {
  if (Math.abs(o.speed - 1) > 1e-6) return { kind: 'plain', reason: 'speed' };
  if (!a || !b) return plainAt('no-beats', a, b, o);
  if (!confident(a)) return plainAt('confidence', a, b, o);
  if (!confident(b)) {
    const p = phasePlan(a, null, b, o);
    return typeof p === 'string' ? plainAt(p, a, b, o) : p;
  }
  const factor = tempoFactor(a, b);
  const close = Math.abs(a.bpm / (b.bpm * factor) - 1) <= MAX_TEMPO_DIFF;
  let reason: PlainReason = 'tempo';
  if (close) {
    const p = beatPlan(a, b, o, factor);
    if (typeof p !== 'string') return p;
    reason = p;
  }
  // Too far apart for a speed change, or no room for a beat mix: a short phase mix.
  const p = phasePlan(a, b, b, o);
  if (typeof p !== 'string') return p;
  return plainAt(close ? reason : p, a, b, o);
}
