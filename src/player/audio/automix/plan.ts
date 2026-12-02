/**
 * "Auto mix": the plan for one change of song. Either a beat mix (the next
 * song starts on a beat of the current one, at the current song's tempo,
 * and the volumes cross over a whole number of beats), or the plain
 * crossfade (`crossfade.ts`) when the beats are not clear enough.
 *
 * Rules:
 * - Both grids need a confidence of `MIN_CONFIDENCE` or more.
 * - The tempos must be within `MAX_TEMPO_DIFF` (8 %), after the next song's
 *   tempo is doubled or halved where that brings it closer.
 * - The overlap is 32, 16, 8 or 4 beats of the current song: the longest
 *   that fits the crossfade length (at most a quarter of the song, as in
 *   `fadeLength`).
 * - It ends on a beat before the current song's last sound, and it starts
 *   at the latest where the current song begins to fade out, so the next
 *   song comes in before the fade. It never starts outside the analysed end
 *   piece of the song.
 * - The next song starts on its first beat at or after its first sound
 *   (leading silence is skipped).
 * - The next song plays at `rate` (tempo of the current one over its own)
 *   during the overlap; the mixer brings it back to 1 afterwards.
 * - At another playback speed than 1 there is no beat mix.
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
  };
}

/** 0.5 let a 3:2 tempo error on swing music and a half-beat grid error through; 0.7 stops both. */
export const MIN_CONFIDENCE = 0.7;
export const MAX_TEMPO_DIFF = 0.08;
const BEAT_CHOICES = [32, 16, 8, 4] as const;
/** The current song's grid must hold this long before the overlap starts. */
const GRID_MARGIN_S = 1;
/** The overlap ends this long before the current song's file ends, at least. */
const END_MARGIN_S = 0.25;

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

export type MixPlan = BeatPlan | { kind: 'plain'; reason: PlainReason };

export interface MixOptions {
  /** The crossfade setting, in seconds. */
  seconds: number;
  /** The current song's length, in seconds. */
  durationA: number;
  /** The playback speed. */
  speed: number;
}

function plain(reason: PlainReason): MixPlan {
  return { kind: 'plain', reason };
}

/** The first beat of a grid at or after `t`. */
function beatAtOrAfter(beat: number, period: number, t: number): number {
  return beat + Math.ceil((t - beat) / period - 1e-9) * period;
}

/** The last beat of a grid at or before `t`. */
function beatAtOrBefore(beat: number, period: number, t: number): number {
  return beat + Math.floor((t - beat) / period + 1e-9) * period;
}

/** The plan for the change from the current song (`a`: its end piece) to the next one (`b`: its start piece). */
export function planMix(a: PieceBeats | null, b: PieceBeats | null, o: MixOptions): MixPlan {
  if (Math.abs(o.speed - 1) > 1e-6) return plain('speed');
  if (!a || !b) return plain('no-beats');
  if (a.confidence < MIN_CONFIDENCE || b.confidence < MIN_CONFIDENCE) return plain('confidence');
  // The next song's tempo, doubled or halved where that is closer to the current one.
  let factor = 1;
  for (const f of [2, 0.5]) if (Math.abs(Math.log((b.bpm * f) / a.bpm)) < Math.abs(Math.log((b.bpm * factor) / a.bpm))) factor = f;
  const rate = a.bpm / (b.bpm * factor);
  if (Math.abs(rate - 1) > MAX_TEMPO_DIFF) return plain('tempo');
  const periodB = b.period / factor;
  const room = fadeLength(o.seconds, o.durationA);
  const beats = BEAT_CHOICES.find((n) => n * a.period <= room + 1e-6);
  if (!beats) return plain('too-short');
  const seconds = beats * a.period;
  const endLimit = Math.min(a.soundEnd, a.to, o.durationA - END_MARGIN_S);
  const endA = beatAtOrBefore(a.beat, a.period, Math.min(endLimit, a.fadeStart + seconds));
  const startA = endA - seconds;
  if (startA < a.from + GRID_MARGIN_S || startA < a.soundStart) return plain('no-room');
  const startB = beatAtOrAfter(b.beat, periodB, Math.max(b.from, b.soundStart - 0.02));
  // The next song's grid must cover the overlap.
  if (startB + seconds * rate > b.to) return plain('no-room');
  return {
    kind: 'beat',
    startA,
    startB,
    beats,
    seconds,
    rate,
    beatA: a.beat,
    periodA: a.period,
    beatB: b.beat,
    periodB,
    bpmA: a.bpm,
    bpmB: b.bpm,
  };
}
