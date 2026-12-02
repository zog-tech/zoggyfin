/** The Auto mix plan and the beat lock. */
import { DONE, LOCK_TOLERANCE_S, lockRate, lockTransition, MAX_NUDGE, MAX_SEEK_MS, phaseError, RAMP_MS, startLock, type LockGrid, type LockState } from '../beat-lock';
import { MAX_TEMPO_DIFF, pieceOf, planMix, type PieceBeats } from '../plan';

function piece(o: Partial<PieceBeats> & { bpm: number; from: number }): PieceBeats {
  const period = 60 / o.bpm;
  return {
    to: o.from + 45,
    period,
    beat: o.from + 0.2,
    confidence: 0.8,
    soundStart: o.from,
    soundEnd: o.from + 45,
    fadeStart: o.from + 45,
    ...o,
  };
}

const opts = { seconds: 8, durationA: 200, speed: 1 };

describe('planMix', () => {
  it('plans a beat mix of 16 beats at 120 BPM with an 8 s crossfade', () => {
    const a = piece({ bpm: 120, from: 155, soundEnd: 199 });
    const b = piece({ bpm: 118, from: 0, soundStart: 1.3 });
    const p = planMix(a, b, opts);
    expect(p.kind).toBe('beat');
    if (p.kind !== 'beat') return;
    expect(p.beats).toBe(16);
    expect(p.seconds).toBeCloseTo(8);
    expect(p.rate).toBeCloseTo(120 / 118);
    // It ends on a beat before the last sound, and starts on a beat.
    expect(p.startA + p.seconds).toBeLessThanOrEqual(199);
    expect(((p.startA - a.beat) / a.period) % 1).toBeCloseTo(0);
    // The next song starts on its first beat after its first sound.
    expect(p.startB).toBeGreaterThanOrEqual(1.28);
    expect(p.startB - p.periodB).toBeLessThan(1.28);
    expect((((p.startB - b.beat) / p.periodB) % 1 + 1) % 1).toBeCloseTo(0);
  });

  it('starts the overlap where the current song begins to fade out', () => {
    const a = piece({ bpm: 120, from: 155, soundEnd: 199.5, fadeStart: 185 });
    const p = planMix(a, piece({ bpm: 120, from: 0 }), { ...opts, seconds: 12 });
    expect(p.kind === 'beat' && p.startA).toBeLessThanOrEqual(185);
    expect(p.kind === 'beat' && p.startA).toBeGreaterThan(184.4);
  });

  it('doubles or halves the next tempo when that is closer', () => {
    const p = planMix(piece({ bpm: 128, from: 155 }), piece({ bpm: 65, from: 0 }), opts);
    expect(p.kind === 'beat' && p.rate).toBeCloseTo(128 / 130);
    expect(p.kind === 'beat' && p.periodB).toBeCloseTo(60 / 130);
    const q = planMix(piece({ bpm: 87, from: 155 }), piece({ bpm: 174, from: 0 }), opts);
    expect(q.kind === 'beat' && q.rate).toBeCloseTo(1);
  });

  it('takes 8 beats when 16 do not fit, and none when 4 do not', () => {
    const p = planMix(piece({ bpm: 120, from: 155 }), piece({ bpm: 120, from: 0 }), { ...opts, seconds: 4 });
    expect(p.kind === 'beat' && p.beats).toBe(8);
    expect(planMix(piece({ bpm: 70, from: 155 }), piece({ bpm: 70, from: 0 }), { ...opts, seconds: 2 })).toEqual({ kind: 'plain', reason: 'too-short' });
  });

  it('keeps the overlap within a quarter of a short song', () => {
    const p = planMix(piece({ bpm: 120, from: 0, to: 20, soundEnd: 20, fadeStart: 20 }), piece({ bpm: 120, from: 0 }), { ...opts, seconds: 12, durationA: 20 });
    expect(p.kind === 'beat' && p.seconds).toBeLessThanOrEqual(5);
  });

  it('falls back to the plain crossfade', () => {
    const a = piece({ bpm: 120, from: 155 });
    const b = piece({ bpm: 120, from: 0 });
    expect(planMix(null, b, opts)).toEqual({ kind: 'plain', reason: 'no-beats' });
    expect(planMix(a, { ...b, confidence: 0.3 }, opts)).toEqual({ kind: 'plain', reason: 'confidence' });
    expect(planMix(a, piece({ bpm: 120 / (1 + MAX_TEMPO_DIFF + 0.01), from: 0 }), opts)).toEqual({ kind: 'plain', reason: 'tempo' });
    expect(planMix(a, piece({ bpm: 96, from: 0 }), opts)).toEqual({ kind: 'plain', reason: 'tempo' });
    expect(planMix(a, b, { ...opts, speed: 1.25 })).toEqual({ kind: 'plain', reason: 'speed' });
    // The current song is silent long before the end piece's grid starts.
    expect(planMix({ ...a, soundEnd: 156 }, b, opts)).toEqual({ kind: 'plain', reason: 'no-room' });
    // The next song's sound starts so late that its grid does not cover the overlap.
    expect(planMix(a, { ...b, soundStart: 40 }, opts)).toEqual({ kind: 'plain', reason: 'no-room' });
  });

  it('moves an analysed piece into song time', () => {
    const p = pieceOf({ bpm: 120, period: 0.5, firstBeat: 0.1, confidence: 0.9, soundStart: 0, soundEnd: 44, fadeStart: 40, length: 45 }, 150);
    expect(p).toMatchObject({ from: 150, to: 195, beat: 150.1, soundEnd: 194, fadeStart: 190 });
  });
});

const grid: LockGrid = { beatA: 100, periodA: 0.5, beatB: 1, periodB: 0.51, rate: 0.51 / 0.5 };

describe('phaseError', () => {
  it('is 0 on the beat, and positive when the next song is ahead', () => {
    expect(phaseError(grid, 100, 1)).toBeCloseTo(0);
    expect(phaseError(grid, 102, 1 + 4 * 0.51)).toBeCloseTo(0);
    expect(phaseError(grid, 100, 1 + 0.051)).toBeCloseTo(0.05);
    expect(phaseError(grid, 100.05, 1)).toBeCloseTo(-0.05);
  });

  it('wraps to half a beat', () => {
    expect(Math.abs(phaseError(grid, 100, 1 + 0.4 * 0.51))).toBeLessThanOrEqual(0.25);
  });
});

describe('lockTransition', () => {
  it('nudges against the error, bounded, then locks', () => {
    let s: LockState = startLock(0);
    s = lockTransition(s, { type: 'measure', at: 250, error: -0.08 });
    expect(s.kind === 'seeking' && s.nudge).toBeCloseTo(MAX_NUDGE);
    s = lockTransition(s, { type: 'measure', at: 500, error: 0.015 });
    expect(s.kind === 'seeking' && s.nudge).toBeCloseTo(-0.01);
    s = lockTransition(s, { type: 'measure', at: 750, error: LOCK_TOLERANCE_S / 2 });
    expect(s.kind === 'seeking' && s.nudge).toBe(0);
    s = lockTransition(s, { type: 'measure', at: 1000, error: 0.002 });
    expect(s.kind).toBe('locked');
  });

  it('returns the same state when a reading changes nothing', () => {
    const s = startLock(0);
    expect(lockTransition(s, { type: 'measure', at: 10, error: null })).toBe(s);
    expect(lockTransition(s, { type: 'tick', at: 10 })).toBe(s);
    expect(lockTransition(DONE, { type: 'cancel' })).toBe(DONE);
    const locked: LockState = { kind: 'locked', since: 0, error: 0, relocks: 0 };
    expect(lockTransition(locked, { type: 'measure', at: 10, error: 0.02 })).toBe(locked);
  });

  it('seeks again when the beat slips, and gives up after too many', () => {
    let s: LockState = { kind: 'locked', since: 0, error: 0, relocks: 0 };
    s = lockTransition(s, { type: 'measure', at: 100, error: 0.05 });
    expect(s).toMatchObject({ kind: 'seeking', relocks: 1 });
    s = { kind: 'locked', since: 0, error: 0, relocks: 2 };
    expect(lockTransition(s, { type: 'measure', at: 100, error: 0.05 }).kind).toBe('free');
  });

  it('frees the rate when it cannot settle in time, and never nudges again', () => {
    let s: LockState = startLock(0);
    s = lockTransition(s, { type: 'measure', at: MAX_SEEK_MS + 1, error: 0.1 });
    expect(s.kind).toBe('free');
    expect(lockTransition(s, { type: 'measure', at: MAX_SEEK_MS + 300, error: 0.1 })).toBe(s);
    expect(lockRate(s, 1.02, 0)).toBe(1.02);
  });

  it('ramps back to rate 1 after the overlap, and cancels to rate 1 at once', () => {
    let s: LockState = lockTransition(startLock(0), { type: 'measure', at: 250, error: 0.03 });
    s = lockTransition(s, { type: 'overlap-end', at: 1000 });
    expect(s.kind).toBe('ramp');
    expect(lockRate(s, 1.04, 1000)).toBeCloseTo(1.04 * (1 - 0.02));
    expect(lockRate(s, 1.04, 1000 + RAMP_MS / 2)).toBeCloseTo((1.04 * 0.98 + 1) / 2);
    expect(lockRate(s, 1.04, 1000 + RAMP_MS)).toBeCloseTo(1);
    expect(lockTransition(s, { type: 'tick', at: 1000 + RAMP_MS })).toBe(DONE);
    expect(lockRate(lockTransition(startLock(0), { type: 'cancel' }), 1.04, 0)).toBe(1);
  });
});
