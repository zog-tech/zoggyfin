/** The Auto mix plan and the beat lock. */
import { DONE, LOCK_TOLERANCE_S, lockRate, lockTransition, MAX_NUDGE, MAX_SEEK_MS, phaseError, RAMP_MS, startLock, type LockGrid, type LockState } from '../beat-lock';
import { MAX_LEAD_SKIP_S, MAX_TAIL_SKIP_S, MAX_TEMPO_DIFF, PHASE_DRIFT_S, pieceOf, planMix, type PieceBeats } from '../plan';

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
    quietStart: o.from + 45,
    fullStart: o.from,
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

  it('takes 8 beats when 16 do not fit, and a short phase mix when 4 do not', () => {
    const p = planMix(piece({ bpm: 120, from: 155 }), piece({ bpm: 120, from: 0 }), { ...opts, seconds: 4 });
    expect(p.kind === 'beat' && p.beats).toBe(8);
    expect(planMix(piece({ bpm: 70, from: 155 }), piece({ bpm: 70, from: 0 }), { ...opts, seconds: 2 })).toMatchObject({ kind: 'phase', beats: 2 });
  });

  it('keeps the overlap within a quarter of a short song', () => {
    const p = planMix(piece({ bpm: 120, from: 0, to: 20, soundEnd: 20, fadeStart: 20 }), piece({ bpm: 120, from: 0 }), { ...opts, seconds: 12, durationA: 20 });
    expect(p.kind === 'beat' && p.seconds).toBeLessThanOrEqual(5);
  });

  it('falls back to the plain crossfade, at points from the music where it can', () => {
    const a = piece({ bpm: 120, from: 155 });
    const b = piece({ bpm: 120, from: 0 });
    expect(planMix(null, null, opts)).toEqual({ kind: 'plain', reason: 'no-beats' });
    expect(planMix(null, b, opts)).toMatchObject({ kind: 'plain', reason: 'no-beats', points: { startA: 200 - 0.25 - 8, startB: 0.2, seconds: 8 } });
    expect(planMix(a, b, { ...opts, speed: 1.25 })).toEqual({ kind: 'plain', reason: 'speed' });
    // Neither beat is clear: a plain crossfade, the next song from its full start.
    expect(planMix({ ...a, confidence: 0.3 }, { ...b, confidence: 0.3, fullStart: 3.3 }, opts)).toMatchObject({ kind: 'plain', reason: 'confidence', points: { startB: 3.3 } });
    // The current song is silent long before the end piece's grid starts: no beat or phase mix.
    expect(planMix({ ...a, soundEnd: 156 }, b, opts)).toMatchObject({ kind: 'plain', reason: 'no-room', points: { startA: 148, seconds: 8 } });
  });

  it('never starts the next song later than 15 s in', () => {
    const p = planMix(piece({ bpm: 120, from: 155 }), piece({ bpm: 120, from: 0, soundStart: 40, fullStart: 40 }), opts);
    expect(p.kind).toBe('beat');
    expect(p.kind === 'beat' && p.startB).toBeGreaterThanOrEqual(MAX_LEAD_SKIP_S - 0.02);
    expect(p.kind === 'beat' && p.startB).toBeLessThan(MAX_LEAD_SKIP_S + 0.5);
  });

  it('moves an analysed piece into song time', () => {
    const p = pieceOf({ bpm: 120, period: 0.5, firstBeat: 0.1, confidence: 0.9, soundStart: 0, soundEnd: 44, fadeStart: 40, quietStart: 42, fullStart: 1, length: 45 }, 150);
    expect(p).toMatchObject({ from: 150, to: 195, beat: 150.1, soundEnd: 194, fadeStart: 190, quietStart: 192, fullStart: 151 });
  });
});

describe('planMix: change points from the music', () => {
  it('ends the beat overlap before the quiet tail, and starts the next song at its full part', () => {
    // The current song is quiet from 190 s (a long fade); the next one has 4 s of quiet lead-in.
    const a = piece({ bpm: 120, from: 155, quietStart: 190, soundEnd: 199 });
    const b = piece({ bpm: 120, from: 0, fullStart: 4.03 });
    const p = planMix(a, b, opts);
    expect(p.kind).toBe('beat');
    if (p.kind !== 'beat') return;
    expect(p.startA + p.seconds).toBeLessThanOrEqual(190);
    expect(p.startA + p.seconds).toBeGreaterThan(189.4);
    // The first beat of the next song at its full part (beats at 0.2 + k/2).
    expect(p.startB).toBeCloseTo(4.2);
  });

  it('never skips more than 20 s of an end with sound', () => {
    const a = piece({ bpm: 120, from: 155, quietStart: 160, soundEnd: 199 });
    const p = planMix(a, piece({ bpm: 120, from: 0 }), opts);
    expect(p.kind === 'beat' && p.startA + p.seconds).toBeGreaterThan(200 - MAX_TAIL_SKIP_S - 0.5);
    expect(p.kind === 'beat' && p.startA + p.seconds).toBeLessThanOrEqual(200 - MAX_TAIL_SKIP_S);
    // Silence may be skipped further: the overlap ends before the last sound.
    const q = planMix({ ...a, soundEnd: 170, fadeStart: 170, quietStart: 170 }, piece({ bpm: 120, from: 0 }), opts);
    expect(q.kind === 'beat' && q.startA + q.seconds).toBeLessThanOrEqual(170);
  });

  it('gives a plain crossfade its start from the music', () => {
    // Trailing silence from 192 s: the clock would cross in silence.
    const a = piece({ bpm: 120, from: 155, confidence: 0.2, soundEnd: 192, quietStart: 191.5, fadeStart: 191 });
    const p = planMix(a, piece({ bpm: 120, from: 0, confidence: 0.2, fullStart: 2.5 }), { ...opts, seconds: 6 });
    expect(p).toMatchObject({ kind: 'plain', reason: 'confidence', points: { startA: 185.5, startB: 2.5, seconds: 6 } });
  });

  it('snaps the next song to its first beat when only its grid is clear', () => {
    const p = planMix(piece({ bpm: 120, from: 155, confidence: 0.2 }), piece({ bpm: 120, from: 0, fullStart: 2.5 }), opts);
    expect(p).toMatchObject({ kind: 'plain', reason: 'confidence', points: { startB: 2.7 } });
  });
});

describe('planMix: phase mix', () => {
  // 100 BPM into 82 BPM: 22 % apart, as found on a real device.
  const a = piece({ bpm: 100, from: 246, beat: 246.347, soundEnd: 284, fadeStart: 282.7, quietStart: 283.8, to: 291 });
  const b = piece({ bpm: 82, from: 0, beat: 0.416, soundStart: 0.37, fullStart: 0.4 });
  const o = { seconds: 8, durationA: 291, speed: 1 };

  it('starts the next song at rate 1 with its first beat on a beat of the current one', () => {
    const p = planMix(a, b, o);
    expect(p.kind).toBe('phase');
    if (p.kind !== 'phase') return;
    expect(p.align).toBe('both');
    // On a beat of each song.
    expect(((p.startA - a.beat) / a.period) % 1).toBeCloseTo(0);
    expect(p.startB).toBeCloseTo(0.416);
    // The overlap ends on a beat before the quiet tail.
    expect(p.startA + p.seconds).toBeLessThanOrEqual(283.8);
    expect(p.startA + p.seconds).toBeGreaterThan(283.8 - a.period);
    // Short: 2 beats here, so the grids drift apart by under PHASE_DRIFT_S.
    expect(p.beats).toBe(2);
    expect(p.seconds).toBeCloseTo(1.2);
    expect(p.seconds * Math.abs(1 - a.period / b.period)).toBeLessThanOrEqual(PHASE_DRIFT_S);
  });

  it('takes up to 4 beats when the drift allows, never longer than the crossfade', () => {
    // 120 into 132 BPM: 10 % apart, 4 beats drift 0.18 s.
    const near = planMix(piece({ bpm: 120, from: 155 }), piece({ bpm: 132, from: 0 }), opts);
    expect(near).toMatchObject({ kind: 'phase', beats: 4 });
    for (const seconds of [2, 4, 6, 10, 12]) {
      const p = planMix(a, b, { ...o, seconds });
      expect(p.kind).toBe('phase');
      expect(p.kind === 'phase' && p.seconds).toBeLessThanOrEqual(seconds);
      expect(p.kind === 'phase' && p.beats).toBeGreaterThanOrEqual(2);
    }
    // 3 beats fit a 2 s crossfade at 100 BPM, 4 do not.
    expect(planMix(piece({ bpm: 100, from: 155 }), piece({ bpm: 112, from: 0 }), { ...opts, seconds: 2 })).toMatchObject({ kind: 'phase', beats: 3 });
  });

  it('is the mix for tempos outside the beat match, and for a beat mix with no room', () => {
    const at = piece({ bpm: 120, from: 155 });
    expect(planMix(at, piece({ bpm: 120 / (1 + MAX_TEMPO_DIFF + 0.01), from: 0 }), opts).kind).toBe('phase');
    expect(planMix(at, piece({ bpm: 96, from: 0 }), opts).kind).toBe('phase');
    // 16 beats need 8 s of the next song's grid; a piece of 9 s from its full start gives 4 beats of phase mix.
    expect(planMix(at, piece({ bpm: 120, from: 0, to: 9, fullStart: 3 }), opts)).toMatchObject({ kind: 'phase' });
  });

  it('aligns the next full start to a beat when only the current beat is clear', () => {
    const p = planMix(a, { ...b, confidence: 0.3, fullStart: 2.34 }, o);
    expect(p).toMatchObject({ kind: 'phase', align: 'a', startB: 2.34, beats: 4, bpmB: null });
  });

  it('falls back to a plain crossfade with points when 2 beats do not fit', () => {
    const p = planMix(a, b, { ...o, seconds: 1 });
    expect(p).toMatchObject({ kind: 'plain', reason: 'too-short', points: { seconds: 1 } });
    expect(p.kind === 'plain' && p.points && p.points.startA + 1).toBeLessThanOrEqual(283.8);
  });
});

describe('planMix on a short song', () => {
  it('still keeps a phase overlap within a quarter of the song', () => {
    const p = planMix(piece({ bpm: 120, from: 0, to: 40, soundEnd: 40, fadeStart: 40, quietStart: 40 }), piece({ bpm: 90, from: 0 }), { ...opts, seconds: 12, durationA: 40 });
    expect(p.kind === 'phase' && p.seconds).toBeLessThanOrEqual(10);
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
