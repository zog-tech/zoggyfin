/**
 * Keeps the next song on the beat of the current one during an Auto mix
 * overlap, then brings it back to its own tempo.
 *
 * A deck that starts from JavaScript starts late, by a time that differs
 * per platform and per start. So the start is not trusted: about every
 * 250 ms the mixer reads both positions and `phaseError` says how far the
 * next song's beat is from the current song's beat. A small, bounded rate
 * nudge on the next song (a phase-locked loop) closes the gap:
 *
 * - `seeking`: the nudge is the error spread over `CORRECT_S`, at most
 *   `MAX_NUDGE` (3 %). Two readings in a row within `LOCK_TOLERANCE_S` lock.
 * - `locked`: no nudge. An error over `RELOCK_S` seeks again (twice at most).
 * - `free`: the loop could not settle in `MAX_SEEK_MS` (or seeks too often):
 *   no more nudges, the volumes go on crossing. It never stalls or loops.
 * - `ramp`: the overlap is over; the rate goes from the mix rate to 1 in
 *   small linear steps over `RAMP_MS`.
 * - `done`: rate 1.
 *
 * Every event that does not apply returns the same object.
 *
 * Pure, so it is unit-tested.
 */

/** The two grids of a beat mix. */
export interface LockGrid {
  /** A beat of the current song, and its period (seconds). */
  beatA: number;
  periodA: number;
  /** A beat of the next song, and its period in its own seconds (after ×2 or ÷2). */
  beatB: number;
  periodB: number;
  /** The next song's rate that matches the tempos. */
  rate: number;
}

export const MAX_NUDGE = 0.03;
export const CORRECT_S = 1.5;
export const LOCK_TOLERANCE_S = 0.012;
export const RELOCK_S = 0.03;
export const MAX_SEEK_MS = 8000;
export const RAMP_MS = 4000;
export const MAX_RELOCKS = 2;

/**
 * How far (seconds of the current song) the next song's beat is ahead of the
 * current song's beat: positive when the next song is ahead. Wrapped to half
 * a beat either way.
 */
export function phaseError(g: LockGrid, posA: number, posB: number): number {
  const a = (posA - g.beatA) / g.periodA;
  const b = (posB - g.beatB) / g.periodB;
  let d = b - a;
  d -= Math.round(d);
  return d * g.periodA;
}

export type LockState =
  | { kind: 'seeking'; since: number; nudge: number; good: number; relocks: number }
  | { kind: 'locked'; since: number; error: number; relocks: number }
  | { kind: 'free'; since: number }
  | { kind: 'ramp'; since: number; from: number }
  | { kind: 'done' };

export type LockEvent =
  /** A reading: the phase error in seconds, or null when a position is not known yet. */
  | { type: 'measure'; at: number; error: number | null }
  /** The overlap ended by itself: ease back to rate 1. */
  | { type: 'overlap-end'; at: number }
  /** Time passes (the ramp). */
  | { type: 'tick'; at: number }
  /** Pause, seek, load, next, a speed change: rate 1 at once. */
  | { type: 'cancel' };

export const DONE: LockState = { kind: 'done' };

export function startLock(at: number): LockState {
  return { kind: 'seeking', since: at, nudge: 0, good: 0, relocks: 0 };
}

function nudgeFor(error: number): number {
  return Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, -error / CORRECT_S));
}

export function lockTransition(s: LockState, e: LockEvent): LockState {
  if (e.type === 'cancel') return s.kind === 'done' ? s : DONE;
  if (s.kind === 'done') return s;
  if (e.type === 'overlap-end') {
    if (s.kind === 'ramp') return s;
    return { kind: 'ramp', since: e.at, from: 1 + (s.kind === 'seeking' ? s.nudge : 0) };
  }
  if (e.type === 'tick') return s.kind === 'ramp' && e.at - s.since >= RAMP_MS ? DONE : s;
  // A reading.
  if (s.kind === 'ramp' || s.kind === 'free') return s;
  if (s.kind === 'seeking') {
    if (e.at - s.since > MAX_SEEK_MS) return { kind: 'free', since: e.at };
    if (e.error === null) return s;
    if (Math.abs(e.error) <= LOCK_TOLERANCE_S) {
      if (s.good + 1 >= 2) return { kind: 'locked', since: e.at, error: e.error, relocks: s.relocks };
      return { ...s, nudge: 0, good: s.good + 1 };
    }
    const nudge = nudgeFor(e.error);
    return nudge === s.nudge && s.good === 0 ? s : { ...s, nudge, good: 0 };
  }
  // Locked.
  if (e.error === null || Math.abs(e.error) <= RELOCK_S) return s;
  if (s.relocks >= MAX_RELOCKS) return { kind: 'free', since: e.at };
  return { kind: 'seeking', since: e.at, nudge: nudgeFor(e.error), good: 0, relocks: s.relocks + 1 };
}

/**
 * The next song's rate for the state now. `base` is the mix rate (tempo of
 * the current song over the next one's). The ramp goes in steps of
 * `stepMs`, so the rate changes a few times a second, not every frame.
 */
export function lockRate(s: LockState, base: number, now: number, stepMs = 250): number {
  switch (s.kind) {
    case 'seeking':
      return base * (1 + s.nudge);
    case 'locked':
    case 'free':
      return base;
    case 'ramp': {
      const steps = Math.ceil(RAMP_MS / stepMs);
      const k = Math.min(steps, Math.floor((now - s.since) / stepMs));
      const from = base * s.from;
      return from + ((1 - from) * k) / steps;
    }
    case 'done':
      return 1;
  }
}
