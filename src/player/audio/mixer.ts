/**
 * The audio engine the session drives: two decks and the crossfade between
 * them. A deck is one native playlist (`engine.ts`). One deck is active: the
 * session's play, pause, seek, position and lock screen go to it.
 *
 * The song after the current one is in one of two places:
 * - in the active deck's playlist, for a change with no gap (the same album,
 *   crossfade off). The native player moves on by itself.
 * - on the other deck, loaded and paused ("cued"), for a crossfade. At
 *   `startOverlap` that deck starts and becomes the active one, and the old
 *   deck plays its last seconds as the "tail". The volumes cross with equal
 *   power (`crossfade.ts`).
 *
 * The other deck is idle, cued or the tail: one union, `Other`. Rules:
 * - Only the active deck's status, track and end reach the session.
 * - Pause, seek, load, next and unload end an overlap at once: the tail stops.
 * - The active deck ends while a song is cued (the overlap never started):
 *   the cued song starts, so the queue does not stop.
 * - A cued song that fails goes back to the active deck's playlist.
 * - The second deck is made only when a crossfade first needs it.
 *
 * "Auto mix" (`automix/`): `armMix` starts the overlap at a planned point of
 * the current song instead of "now". A timer fires a little before that
 * point, earlier by the start delay measured on the last mixes. Three kinds
 * (`MixStart`):
 * - `beat`: the new deck plays at the mix rate; during the overlap the mixer
 *   reads both positions about every 250 ms and the beat lock
 *   (`automix/beat-lock.ts`) nudges the new deck's rate until the beats line
 *   up. After the overlap the rate eases back to 1.
 * - `phase`: the new deck starts at rate 1 with its beat on a beat of the
 *   current song; no lock. Its first reading teaches the start delay.
 * - `point`: a plain crossfade that starts at a point from the music; no
 *   lock. Its first reading also teaches the start delay.
 * Pause, seek, load, next, unload and a speed change end it all at once:
 * the rate goes back to the user's speed.
 *
 * No native imports: the decks come from a factory, so it is unit-tested
 * with fake decks.
 */
import { lockRate, lockTransition, type LockGrid, type LockState, phaseError, startLock } from './automix/beat-lock';
import { overlapGains } from './crossfade';
import type { AudioEngineEvent, AudioEngineListener, EngineTrack, LockScreenControls, LockScreenInfo } from './engine';

/** What the mixer needs from a deck (`AudioEngine`). */
export interface Deck {
  subscribe(l: AudioEngineListener): () => void;
  readonly loaded: boolean;
  readonly position: number;
  readonly duration: number;
  livePosition(): number;
  /** The position read from the player now, for the beat lock (the live position where it cannot be read). */
  precisePosition(): number;
  readonly currentKey: string | null;
  readonly nextKey: string | null;
  load(current: EngineTrack, next: EngineTrack | null, startSeconds: number, autoplay: boolean): Promise<void>;
  setNext(next: EngineTrack | null): void;
  next(): void;
  play(): void;
  pause(): void;
  seekTo(seconds: number): void;
  setRate(rate: number): void;
  setVolume(volume: number): void;
  setLockScreen(info: LockScreenInfo, controls: LockScreenControls): void;
  dropLockScreen(): void;
  release(): void;
  unload(): void;
  resetAudioMode(): void;
}

type Other =
  | { kind: 'idle' }
  /** `track` is loaded on the other deck at `start` (seconds) and waits for the overlap. */
  | { kind: 'cued'; track: EngineTrack; start: number }
  /** The other deck plays the end of the last song. `then` is cued when it has gone. */
  | { kind: 'tail'; startedAt: number; ms: number; then: EngineTrack | null };

const IDLE: Other = { kind: 'idle' };
/** The volume step of an overlap. */
const STEP_MS = 50;
/** An overlap is never shorter than this, so a late start still sounds like a fade. */
const MIN_OVERLAP_S = 0.5;

/** How often the beat lock reads the two positions during an overlap. */
const MEASURE_MS = 250;
/** The rate step of the ramp back to 1 after a beat mix. */
const RAMP_STEP_MS = 250;
/** A planned beat mix this late (in beats) still runs: the beat lock catches up. Later: no beat mix. */
const LATE_BEATS = 0.25;
/** A planned phase mix this late still runs (no lock catches up). Later: no phase mix. */
const LATE_PHASE_S = 0.03;
/** A planned plain crossfade this late still runs. */
const LATE_POINT_S = 1;
/** The start delay learned from the last mixes is kept within this (seconds). */
const MAX_START_LAG_S = 0.3;
/** The new deck must have moved this far from its start before a reading counts. */
const MOVED_S = 0.05;

export interface MixerClock {
  now(): number;
  every(ms: number, fn: () => void): () => void;
  after(ms: number, fn: () => void): () => void;
}

const realClock: MixerClock = {
  now: () => Date.now(),
  every: (ms, fn) => {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  },
  after: (ms, fn) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

/** A beat mix the session planned (`automix/plan.ts`). */
export interface BeatStart {
  /** The current song's position when the overlap starts, and the overlap's length (seconds). */
  startA: number;
  seconds: number;
  /** The next song's position that goes with `startA` (a beat). Its cued start may be a little earlier. */
  startB: number;
  grid: LockGrid;
}

/**
 * A mix the session planned: a beat mix (with the beat lock), a phase mix
 * (rate 1, a beat on a beat, `periodA` for the log) or a plain crossfade at
 * a point (rate 1).
 */
export type MixStart =
  | ({ kind: 'beat' } & BeatStart)
  | { kind: 'phase'; startA: number; seconds: number; startB: number; periodA: number }
  | { kind: 'point'; startA: number; seconds: number; startB: number };

/** The mix that runs: the overlap, then (a beat mix) the ramp back to rate 1. */
interface MixRun {
  kind: MixStart['kind'];
  /** The beat lock of a beat mix; null for the others (the rate stays 1). */
  grid: LockGrid | null;
  lock: LockState | null;
  /** The planned positions that go together. */
  planA: number;
  planB: number;
  /** The new song's position at its start, and when the last reading was. */
  startB: number;
  measuredAt: number;
  rate: number;
  /** The first reading is the start delay: it is learned once (without a lock, only from a start that was on time). */
  learned: boolean;
}

export type MixerLog = (event: string, data: Record<string, string | number | boolean | null>) => void;

function round(x: number, digits: number): number {
  const f = Math.pow(10, digits);
  return Math.round(x * f) / f;
}

export class AudioMixer {
  private active: Deck;
  private spare: Deck | null = null;
  private other: Other = IDLE;
  private listeners = new Set<AudioEngineListener>();
  private master = 1;
  private rate = 1;
  private stopSteps: (() => void) | null = null;
  /** A beat mix that waits for its start, and the one that runs. */
  private armed: { cancel: () => void } | null = null;
  private beat: MixRun | null = null;
  private stopRamp: (() => void) | null = null;
  /** How late a deck starts after its play (seconds), learned from the beat lock's first reading. */
  private startLag = 0;

  constructor(
    private makeDeck: () => Deck,
    private clock: MixerClock = realClock,
    private log: MixerLog = () => {},
  ) {
    this.active = this.adopt(makeDeck());
  }

  private adopt(deck: Deck): Deck {
    deck.subscribe((e) => this.onDeck(deck, e));
    return deck;
  }

  private spareDeck(): Deck {
    if (!this.spare) {
      this.spare = this.adopt(this.makeDeck());
      if (this.rate !== 1) this.spare.setRate(this.rate);
    }
    return this.spare;
  }

  subscribe(l: AudioEngineListener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(e: AudioEngineEvent) {
    this.listeners.forEach((l) => l(e));
  }

  private onDeck(deck: Deck, e: AudioEngineEvent) {
    // The lock screen's next and previous: from the deck that owns it.
    if (e.type === 'remote') {
      this.emit(e);
      return;
    }
    if (deck === this.active) {
      // The overlap did not start (the length was not known): go on with the cued song.
      if (e.type === 'ended' && this.other.kind === 'cued') this.startCued();
      else this.emit(e);
      return;
    }
    if (this.other.kind === 'tail' && (e.type === 'ended' || e.type === 'error')) this.finishOverlap();
    else if (this.other.kind === 'cued' && e.type === 'error') {
      // The cued song did not load: the active deck's playlist tries it, and reports a failure.
      const track = this.other.track;
      this.dropCue();
      this.active.setNext(track);
    }
  }

  // ---- The active deck -----------------------------------------------------------

  get loaded(): boolean {
    return this.active.loaded;
  }

  get position(): number {
    return this.active.position;
  }

  get duration(): number {
    return this.active.duration;
  }

  livePosition(): number {
    return this.active.livePosition();
  }

  get currentKey(): string | null {
    return this.active.currentKey;
  }

  /** The key that plays after the current one: the cued song, or the next in the active playlist. */
  get nextKey(): string | null {
    return this.other.kind === 'cued' ? this.other.track.key : this.active.nextKey;
  }

  /** The key of the song that waits for an overlap, if any. */
  get cuedKey(): string | null {
    return this.other.kind === 'cued' ? this.other.track.key : null;
  }

  /** Replaces what plays. The next track goes into the active playlist; `setNext` can cue it later. */
  async load(current: EngineTrack, next: EngineTrack | null, startSeconds: number, autoplay: boolean): Promise<void> {
    this.cancelBeat();
    this.endOverlap();
    this.dropCue();
    await this.active.load(current, next, startSeconds, autoplay);
  }

  /**
   * Sets the track after the current one (or none). With `overlap`, it waits
   * on the other deck for a crossfade; else it joins the active playlist.
   * `start` (seconds) is where the cued song starts (Auto mix skips its
   * leading silence); a new start or a new URL loads it again.
   */
  setNext(next: EngineTrack | null, overlap = false, start?: number): void {
    if (!next || !overlap) {
      if (this.other.kind === 'cued') this.dropCue();
      else if (this.other.kind === 'tail') this.other = { ...this.other, then: null };
      this.active.setNext(next);
      return;
    }
    this.active.setNext(null);
    const at = start ?? next.offset ?? 0;
    if (this.other.kind === 'cued' && this.other.track.key === next.key) {
      if (start === undefined || (Math.abs(this.other.start - at) < 0.01 && this.other.track.uri === next.uri)) return;
      this.dropCue();
    }
    if (this.other.kind === 'tail') {
      this.other = { ...this.other, then: next };
      return;
    }
    this.cue(next, at);
  }

  private cue(track: EngineTrack, start = track.offset ?? 0) {
    const deck = this.spareDeck();
    this.other = { kind: 'cued', track, start };
    deck.setVolume(0);
    void deck.load(track, null, start, false).catch(() => {
      if (this.other.kind !== 'cued' || this.other.track !== track) return;
      this.dropCue();
      this.active.setNext(track);
    });
  }

  private dropCue() {
    if (this.other.kind !== 'cued') return;
    this.disarm();
    this.other = IDLE;
    this.spare?.release();
  }

  /**
   * Starts the cued song over the end of the current one. `seconds` is the
   * wanted length; the time the current song has left is the limit. False
   * when no song is cued (the caller fades the old way).
   */
  startOverlap(seconds: number): boolean {
    if (this.other.kind !== 'cued' || !this.spare) return false;
    this.disarm();
    const old = this.active;
    const left = old.duration > 0 ? old.duration - old.livePosition() : seconds;
    const length = Math.max(MIN_OVERLAP_S, Math.min(seconds, left));
    const key = this.other.track.key;
    this.swap();
    this.other = { kind: 'tail', startedAt: this.clock.now(), ms: length * 1000, then: null };
    this.step();
    this.active.play();
    this.stopSteps = this.clock.every(STEP_MS, () => this.step());
    this.emit({ type: 'track', key, previousKey: old.currentKey, at: Date.now(), overlap: true });
    return true;
  }

  /** Makes the other deck the active one. The old deck gives up the lock screen. */
  private swap() {
    const old = this.active;
    if (!this.spare) return;
    this.active = this.spare;
    this.spare = old;
    old.dropLockScreen();
  }

  /** True while a planned mix waits for its start. */
  get beatArmed(): boolean {
    return this.armed !== null;
  }

  /** Starts a beat mix: `armMix` with the kind `beat`. */
  armBeat(b: BeatStart): boolean {
    return this.armMix({ kind: 'beat', ...b });
  }

  /**
   * Starts a planned mix (`automix/plan.ts`) when the current song reaches
   * `startA`. False when no song is cued, a mix waits or runs already, or
   * the start has passed by more than its kind allows (a quarter beat for a
   * beat mix, `LATE_PHASE_S` for a phase mix, `LATE_POINT_S` for a plain
   * one): the caller then fades the plain way.
   */
  armMix(m: MixStart): boolean {
    if (this.other.kind !== 'cued' || !this.spare || this.armed || this.beat) return false;
    const rate = m.kind === 'beat' ? m.grid.rate : 1;
    // The cued song may start a little before its planned point (a deck skips a start seek under
    // 0.5 s): it then starts earlier by the time it takes to reach that point.
    const behind = Math.max(0, m.startB - this.other.start);
    const lead = m.startA - behind / rate - this.active.precisePosition() - this.startLag;
    const late = m.kind === 'beat' ? LATE_BEATS * m.grid.periodA : m.kind === 'phase' ? LATE_PHASE_S : LATE_POINT_S;
    if (lead < -late) {
      this.log('mix-late', { kind: m.kind, leadMs: Math.round(lead * 1000) });
      return false;
    }
    const onTime = lead >= 0;
    const cancel = this.clock.after(Math.max(0, lead * 1000), () => {
      this.armed = null;
      this.startMix(m, onTime);
    });
    this.armed = { cancel };
    return true;
  }

  private disarm() {
    this.armed?.cancel();
    this.armed = null;
  }

  /** The session dropped its plan (the setting, the queue): a beat mix that waits does not start. */
  disarmBeat(): void {
    this.disarm();
  }

  private startMix(m: MixStart, onTime: boolean) {
    if (this.other.kind !== 'cued' || !this.spare) return;
    const startB = this.other.start;
    const grid = m.kind === 'beat' ? m.grid : null;
    const rate = grid ? grid.rate : this.rate;
    if (grid) this.spare.setRate(rate);
    if (!this.startOverlap(m.seconds)) {
      this.spare.setRate(this.rate);
      return;
    }
    const now = this.clock.now();
    // Without a lock, a late start would teach a wrong delay: it is not learned from.
    this.beat = { kind: m.kind, grid, lock: grid ? startLock(now) : null, planA: m.startA, planB: m.startB, startB, measuredAt: now, rate, learned: !grid && !onTime };
    const beats = m.kind === 'beat' ? Math.round(m.seconds / m.grid.periodA) : m.kind === 'phase' ? Math.round(m.seconds / m.periodA) : null;
    this.log('mix-start', { kind: m.kind, rate: round(rate, 4), lagMs: Math.round(this.startLag * 1000), beats, seconds: round(m.seconds, 2) });
  }

  /**
   * One reading of the two positions during a mix. The first one teaches the
   * start delay; in a beat mix the lock moves and the new deck's rate follows.
   */
  private measure() {
    const run = this.beat;
    const tail = this.spare;
    if (!run || !tail || this.other.kind !== 'tail') return;
    if (!run.grid && run.learned) return;
    const now = this.clock.now();
    if (now - run.measuredAt < MEASURE_MS) return;
    run.measuredAt = now;
    // Read the old deck before and after the new one, so the time between the reads cancels out.
    const a1 = tail.precisePosition();
    const posB = this.active.precisePosition();
    const posA = (a1 + tail.precisePosition()) / 2;
    const moved = posB > run.startB + MOVED_S;
    // Without a lock the rate is 1, so the error is the time error itself (the grids may differ).
    const error = !moved ? null : run.grid ? phaseError(run.grid, posA, posB) : posB - run.planB - (posA - run.planA) * run.rate;
    if (error !== null && !run.learned) {
      // The first reading, before any nudge, is how late the new deck started (negative: late).
      run.learned = true;
      this.startLag = Math.max(0, Math.min(MAX_START_LAG_S, this.startLag - error));
      this.log('mix-first', { kind: run.kind, errorMs: Math.round(error * 1000), lagMs: Math.round(this.startLag * 1000) });
    }
    if (run.grid) this.moveLock({ type: 'measure', at: now, error }, error);
  }

  private moveLock(e: Parameters<typeof lockTransition>[1], error: number | null = null) {
    const run = this.beat;
    if (!run || !run.grid || !run.lock) return;
    const prev = run.lock;
    run.lock = lockTransition(prev, e);
    const rate = lockRate(run.lock, run.grid.rate, this.clock.now(), RAMP_STEP_MS);
    if (Math.abs(rate - run.rate) > 1e-4) {
      run.rate = rate;
      this.active.setRate(rate);
    }
    if (run.lock.kind !== prev.kind) this.log('mix-lock', { state: run.lock.kind, errorMs: error === null ? null : round(error * 1000, 1), rate: round(run.rate, 4) });
    if (run.lock.kind === 'done') this.endBeat();
  }

  /** The beat mix is over (ramp done): the new deck plays at the user's speed. */
  private endBeat() {
    this.stopRamp?.();
    this.stopRamp = null;
    if (!this.beat) return;
    this.beat = null;
    this.active.setRate(this.rate);
  }

  /** Pause, seek, load, next, unload, a speed change: no beat mix any more, the user's speed at once. */
  private cancelBeat() {
    this.disarm();
    if (this.beat) this.log('mix-cancel', { kind: this.beat.kind, state: this.beat.lock?.kind ?? null });
    this.endBeat();
  }

  /** One volume step of the overlap; ends it when its time is over. */
  private step() {
    if (this.other.kind !== 'tail') return;
    const x = (this.clock.now() - this.other.startedAt) / this.other.ms;
    if (x >= 1) {
      this.finishOverlap();
      return;
    }
    const g = overlapGains(x);
    this.active.setVolume(this.master * g.into);
    this.spare?.setVolume(this.master * g.out);
    this.measure();
  }

  /** The overlap ran to its end (or the old song ended): a beat mix eases back to rate 1, another mix is over. */
  private finishOverlap() {
    this.endOverlap();
    if (!this.beat) return;
    if (!this.beat.lock) {
      this.endBeat();
      return;
    }
    this.moveLock({ type: 'overlap-end', at: this.clock.now() });
    if (!this.beat) return;
    this.stopRamp = this.clock.every(RAMP_STEP_MS, () => this.moveLock({ type: 'tick', at: this.clock.now() }));
  }

  /** Stops the tail now. The active deck gets the full volume, and a waiting song is cued. */
  private endOverlap() {
    if (this.other.kind !== 'tail') return;
    const then = this.other.then;
    this.stopSteps?.();
    this.stopSteps = null;
    this.other = IDLE;
    this.spare?.release();
    this.active.setVolume(this.master);
    if (then) this.cue(then);
  }

  /** The cued song starts now with no overlap (Next, or the current song ended). */
  private startCued() {
    if (this.other.kind !== 'cued') return;
    const key = this.other.track.key;
    const old = this.active;
    const previousKey = old.currentKey;
    this.swap();
    this.other = IDLE;
    old.release();
    this.active.setVolume(this.master);
    this.active.play();
    this.emit({ type: 'track', key, previousKey, at: Date.now() });
  }

  /** Moves to the next track that is ready: the cued song, or the next in the active playlist. */
  next(): void {
    this.cancelBeat();
    this.endOverlap();
    if (this.other.kind === 'cued') this.startCued();
    else this.active.next();
  }

  play(): void {
    this.active.play();
  }

  pause(): void {
    this.cancelBeat();
    this.endOverlap();
    this.active.pause();
  }

  seekTo(seconds: number): void {
    this.cancelBeat();
    this.endOverlap();
    this.active.seekTo(seconds);
  }

  setRate(rate: number): void {
    this.cancelBeat();
    this.rate = rate;
    this.active.setRate(rate);
    this.spare?.setRate(rate);
  }

  /** The volume of what plays (0 to 1). During an overlap it is shared between the two decks. */
  setVolume(volume: number): void {
    this.master = Math.max(0, Math.min(1, volume));
    if (this.other.kind === 'tail') this.step();
    else this.active.setVolume(this.master);
  }

  setLockScreen(info: LockScreenInfo, controls: LockScreenControls): void {
    this.active.setLockScreen(info, controls);
  }

  unload(): void {
    this.cancelBeat();
    this.endOverlap();
    this.dropCue();
    this.active.unload();
  }

  resetAudioMode(): void {
    this.active.resetAudioMode();
    this.spare?.resetAudioMode();
  }
}
