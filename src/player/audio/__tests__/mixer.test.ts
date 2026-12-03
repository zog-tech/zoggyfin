/** The two-deck mixer with fake decks and a clock the test moves. */
import { phaseError, type LockGrid } from '../automix/beat-lock';
import type { AudioEngineEvent, AudioEngineListener, EngineTrack } from '../engine';
import { AudioMixer, type Deck, type MixerClock, type MixerLog } from '../mixer';

class FakeDeck implements Deck {
  listeners = new Set<AudioEngineListener>();
  keys: string[] = [];
  volume = 1;
  playing = false;
  position = 0;
  duration = 0;
  lockScreen = false;
  calls: string[] = [];
  rate = 1;
  rates: number[] = [];
  /** How late (ms) the sound starts after a play. */
  startDelayMs = 0;
  /** While it plays: the position `from` at time `at` (ms), moving at `rate`. */
  run: { at: number; from: number } | null = null;

  constructor(private now: () => number = () => 0) {}

  precisePosition() {
    if (!this.run) return this.position;
    return this.run.from + (Math.max(0, this.now() - this.run.at) / 1000) * this.rate;
  }

  subscribe(l: AudioEngineListener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  send(e: AudioEngineEvent) {
    this.listeners.forEach((l) => l(e));
  }
  get loaded() {
    return this.keys.length > 0;
  }
  livePosition() {
    return this.position;
  }
  get currentKey() {
    return this.keys[0] ?? null;
  }
  get nextKey() {
    return this.keys[1] ?? null;
  }
  async load(current: EngineTrack, next: EngineTrack | null, start: number, autoplay: boolean) {
    this.keys = next ? [current.key, next.key] : [current.key];
    this.playing = autoplay;
    this.position = start;
    this.run = null;
  }
  setNext(next: EngineTrack | null) {
    this.keys = this.keys.slice(0, 1);
    if (next) this.keys.push(next.key);
  }
  next() {
    this.calls.push('next');
  }
  play() {
    this.playing = true;
    this.run ??= { at: this.now() + this.startDelayMs, from: this.position };
  }
  pause() {
    this.playing = false;
    this.position = this.precisePosition();
    this.run = null;
  }
  seekTo(s: number) {
    this.position = s;
    if (this.run) this.run = { at: this.now(), from: s };
  }
  setRate(r: number) {
    if (this.run && this.now() >= this.run.at) this.run = { at: this.now(), from: this.precisePosition() };
    this.rate = r;
    this.rates.push(r);
  }
  setVolume(v: number) {
    this.volume = v;
  }
  setLockScreen() {
    this.lockScreen = true;
  }
  dropLockScreen() {
    this.lockScreen = false;
  }
  release() {
    this.calls.push('release');
    this.keys = [];
    this.playing = false;
    this.run = null;
  }
  unload() {
    this.calls.push('unload');
    this.keys = [];
    this.playing = false;
    this.run = null;
  }
  resetAudioMode() {}
}

function setup() {
  const decks: FakeDeck[] = [];
  let now = 0;
  let tick: (() => void) | null = null;
  let timers: { at: number; fn: () => void }[] = [];
  const clock: MixerClock = {
    now: () => now,
    every: (_ms, fn) => {
      tick = fn;
      return () => {
        if (tick === fn) tick = null;
      };
    },
    after: (ms, fn) => {
      const timer = { at: now + ms, fn };
      timers.push(timer);
      return () => {
        timers = timers.filter((x) => x !== timer);
      };
    },
  };
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  const log: MixerLog = (event, data) => logs.push({ event, data });
  const mixer = new AudioMixer(
    () => {
      const d = new FakeDeck(() => now);
      decks.push(d);
      return d;
    },
    clock,
    log,
  );
  const events: AudioEngineEvent[] = [];
  mixer.subscribe((e) => events.push(e));
  return {
    mixer,
    decks,
    events,
    logs,
    /** Moves the clock in steps of 50 ms (the overlap's step), firing due timers. */
    advance(ms: number) {
      const end = now + ms;
      while (now < end) {
        now = Math.min(end, now + 50);
        for (const t of timers.filter((x) => x.at <= now)) {
          timers = timers.filter((x) => x !== t);
          t.fn();
        }
        tick?.();
      }
    },
    ticking: () => tick !== null,
    now: () => now,
  };
}

const a: EngineTrack = { key: 'a', uri: 'a.mp3' };
const b: EngineTrack = { key: 'b', uri: 'b.mp3' };
const c: EngineTrack = { key: 'c', uri: 'c.mp3' };

describe('AudioMixer', () => {
  it('keeps one deck when no crossfade is asked for', async () => {
    const t = setup();
    await t.mixer.load(a, b, 0, true);
    t.mixer.setNext(c);
    expect(t.decks).toHaveLength(1);
    expect(t.mixer.nextKey).toBe('c');
    expect(t.mixer.cuedKey).toBeNull();
    t.mixer.next();
    expect(t.decks[0]?.calls).toContain('next');
  });

  it('cues the next song on the second deck, silent and paused', async () => {
    const t = setup();
    await t.mixer.load(a, b, 0, true);
    t.mixer.setNext(b, true);
    expect(t.decks).toHaveLength(2);
    expect(t.decks[0]?.keys).toEqual(['a']);
    expect(t.decks[1]?.keys).toEqual(['b']);
    expect(t.decks[1]?.playing).toBe(false);
    expect(t.mixer.nextKey).toBe('b');
    expect(t.mixer.cuedKey).toBe('b');
    expect(t.mixer.currentKey).toBe('a');
  });

  it('crosses the two volumes with equal power and then frees the old deck', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.duration = 200;
    first.position = 194;
    expect(t.mixer.startOverlap(6)).toBe(true);
    // The new song is the current one at once, and it plays from silence.
    expect(t.mixer.currentKey).toBe('b');
    expect(second.playing).toBe(true);
    expect(second.volume).toBeCloseTo(0);
    expect(first.volume).toBeCloseTo(1);
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'track', key: 'b', previousKey: 'a', overlap: true }));
    t.advance(3000);
    expect(first.volume).toBeCloseTo(Math.SQRT1_2);
    expect(second.volume).toBeCloseTo(Math.SQRT1_2);
    t.advance(3000);
    expect(second.volume).toBe(1);
    expect(first.calls).toContain('release');
    expect(t.ticking()).toBe(false);
  });

  it('makes the overlap as long as the old song has left', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.duration = 200;
    first.position = 198;
    t.mixer.startOverlap(6);
    t.advance(1000);
    expect(second.volume).toBeCloseTo(Math.SQRT1_2);
  });

  it('shares the master volume between the decks during an overlap', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.duration = 100;
    first.position = 96;
    t.mixer.startOverlap(4);
    t.advance(2000);
    t.mixer.setVolume(0.5);
    expect(first.volume).toBeCloseTo(0.5 * Math.SQRT1_2);
    expect(second.volume).toBeCloseTo(0.5 * Math.SQRT1_2);
    t.advance(2000);
    expect(second.volume).toBe(0.5);
  });

  it('does not start an overlap with no cued song', async () => {
    const t = setup();
    await t.mixer.load(a, b, 0, true);
    expect(t.mixer.startOverlap(6)).toBe(false);
    expect(t.events).toHaveLength(0);
  });

  it('passes only the active deck to the listeners', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    second.send({ type: 'status', position: 0, duration: 100, playing: false, buffering: false, loaded: true });
    expect(t.events).toHaveLength(0);
    first.send({ type: 'status', position: 5, duration: 100, playing: true, buffering: false, loaded: true });
    expect(t.events).toHaveLength(1);
    second.send({ type: 'remote', command: 'next' });
    expect(t.events).toHaveLength(2);
  });

  it('ends the overlap when the tail ends early, and on pause', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.duration = 100;
    first.position = 94;
    t.mixer.startOverlap(6);
    first.send({ type: 'ended' });
    expect(second.volume).toBe(1);
    expect(first.calls).toContain('release');
    // The tail's end is not the queue's end.
    expect(t.events.some((e) => e.type === 'ended')).toBe(false);

    t.mixer.setNext(c, true);
    second.duration = 100;
    second.position = 95;
    t.mixer.startOverlap(5);
    t.mixer.pause();
    expect(first.playing).toBe(false);
    expect(first.volume).toBe(1);
    expect(second.keys).toEqual([]);
  });

  it('cues the song after the next one once the tail has gone', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.duration = 100;
    first.position = 96;
    t.mixer.startOverlap(4);
    t.mixer.setNext(c, true);
    // The old deck still plays the tail.
    expect(first.keys).toEqual(['a']);
    expect(t.mixer.cuedKey).toBeNull();
    t.advance(4000);
    expect(first.keys).toEqual(['c']);
    expect(t.mixer.cuedKey).toBe('c');
  });

  it('starts the cued song when the current one ends before any overlap', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.send({ type: 'ended' });
    expect(second.playing).toBe(true);
    expect(second.volume).toBe(1);
    expect(t.events).toEqual([expect.objectContaining({ type: 'track', key: 'b', previousKey: 'a' })]);
    expect(t.events[0]).not.toHaveProperty('overlap');
  });

  it('starts the cued song at once on Next', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    t.mixer.next();
    expect(t.mixer.currentKey).toBe('b');
    expect(t.decks[0]?.calls).toContain('release');
    expect(t.decks[1]?.playing).toBe(true);
  });

  it('moves a cued song back to the playlist when the crossfade is turned off, or when it fails', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    t.mixer.setNext(b, false);
    expect(t.decks[0]?.keys).toEqual(['a', 'b']);
    expect(t.decks[1]?.keys).toEqual([]);
    expect(t.mixer.cuedKey).toBeNull();

    t.mixer.setNext(b, true);
    t.decks[1]?.send({ type: 'error', message: 'no' });
    expect(t.decks[0]?.keys).toEqual(['a', 'b']);
    expect(t.mixer.cuedKey).toBeNull();
    expect(t.events.some((e) => e.type === 'error')).toBe(false);
  });

  it('gives the lock screen to the deck that plays', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setLockScreen({ title: 'A' }, 'tracks');
    t.mixer.setNext(b, true);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.duration = 100;
    first.position = 95;
    t.mixer.startOverlap(5);
    expect(first.lockScreen).toBe(false);
    t.mixer.setLockScreen({ title: 'B' }, 'tracks');
    expect(second.lockScreen).toBe(true);
  });

  it('drops the cue and the tail on a new load', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    await t.mixer.load(c, null, 0, true);
    expect(t.mixer.cuedKey).toBeNull();
    expect(t.mixer.currentKey).toBe('c');
    expect(t.decks[1]?.keys).toEqual([]);
  });
});

describe('AudioMixer: Auto mix', () => {
  /** A at 120 BPM (beats on whole half-seconds), B at 117.6 BPM from 1.02 s: B plays 2 % fast to match. */
  const grid: LockGrid = { beatA: 0, periodA: 0.5, beatB: 1.02, periodB: 0.51, rate: 1.02 };
  const plan = { startA: 184, seconds: 8, startB: 1.02, grid };

  async function playing(delayMs = 0) {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true, 1.02);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.duration = 200;
    first.position = 182.5;
    first.play();
    second.startDelayMs = delayMs;
    return { t, first, second };
  }

  /** The phase error now (ms), from the decks as the test sees them. */
  function errorMs(first: FakeDeck, second: FakeDeck) {
    return phaseError(grid, first.precisePosition(), second.precisePosition()) * 1000;
  }

  it('cues the next song at its planned start, and again when the start moves', async () => {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true);
    expect(t.decks[1]?.position).toBe(0);
    t.mixer.setNext(b, true, 1.02);
    expect(t.decks[1]?.position).toBe(1.02);
    expect(t.mixer.cuedKey).toBe('b');
    // The same start does not load it again.
    const loads = t.decks[1]?.calls.length;
    t.mixer.setNext(b, true, 1.02);
    expect(t.decks[1]?.calls.length).toBe(loads);
  });

  it('starts the overlap on the planned beat, at the mix rate, and ends at rate 1', async () => {
    const { t, first, second } = await playing();
    expect(t.mixer.armBeat(plan)).toBe(true);
    expect(t.mixer.beatArmed).toBe(true);
    t.advance(1450);
    expect(second.playing).toBe(false);
    t.advance(100);
    expect(second.playing).toBe(true);
    expect(t.mixer.currentKey).toBe('b');
    expect(second.rates[0]).toBeCloseTo(1.02);
    expect(Math.abs(errorMs(first, second))).toBeLessThan(15);
    t.advance(8000);
    // The overlap is over; the rate eases back to 1 in small steps, then stays there.
    expect(first.calls).toContain('release');
    expect(second.volume).toBe(1);
    t.advance(4500);
    expect(second.rate).toBe(1);
    const ramp = second.rates.filter((r) => r > 1 && r < 1.019);
    expect(ramp.length).toBeGreaterThan(5);
    expect(t.ticking()).toBe(false);
  });

  it('starts earlier when the cued song starts before its beat', async () => {
    const { t, first, second } = await playing();
    // A deck skips a start seek under 0.5 s: the song is cued at 0, its beat is at 0.3 s.
    t.mixer.setNext(b, true, 0);
    t.mixer.armBeat({ ...plan, startB: 0.3, grid: { ...grid, beatB: 0.3 } });
    // It fires 0.3 s early (within the 50 ms test step), then the lock takes the rest.
    t.advance(1300);
    expect(second.playing).toBe(true);
    expect(Math.abs(phaseError({ ...grid, beatB: 0.3 }, first.precisePosition(), second.precisePosition()) * 1000)).toBeLessThan(60);
    t.advance(3000);
    expect(second.playing).toBe(true);
    expect(Math.abs(phaseError({ ...grid, beatB: 0.3 }, first.precisePosition(), second.precisePosition()) * 1000)).toBeLessThan(15);
  });

  it('locks the beat when the new deck starts 80 ms late, with nudges of 3 % or less', async () => {
    const { t, first, second } = await playing(80);
    t.mixer.armBeat(plan);
    t.advance(1600);
    expect(errorMs(first, second)).toBeLessThan(-60);
    t.advance(4000);
    expect(Math.abs(errorMs(first, second))).toBeLessThan(12);
    for (const r of second.rates) expect(Math.abs(r / 1.02 - 1)).toBeLessThanOrEqual(0.0301);
    expect(t.logs.map((l) => l.event)).toEqual(expect.arrayContaining(['mix-start', 'mix-first', 'mix-lock']));
    expect(t.logs.find((l) => l.event === 'mix-lock' && l.data.state === 'locked')).toBeTruthy();
  });

  it('starts the next mix earlier by the delay it measured', async () => {
    const one = await playing(80);
    one.t.mixer.armBeat(plan);
    one.t.advance(2000);
    const lag = one.t.logs.find((l) => l.event === 'mix-first')?.data.lagMs;
    expect(lag).toBeGreaterThan(30);
    expect(lag).toBeLessThanOrEqual(80);
  });

  it('keeps crossing the volumes when the beat cannot settle', async () => {
    const { t, first, second } = await playing();
    // A drifting grid: the next song is not really at that tempo.
    t.mixer.armBeat({ ...plan, seconds: 12, grid: { ...grid, rate: 1.02, periodB: 0.6 } });
    t.advance(1500 + 12_500);
    expect(t.logs.find((l) => l.event === 'mix-lock' && l.data.state === 'free')).toBeTruthy();
    expect(first.calls).toContain('release');
    expect(second.volume).toBe(1);
    t.advance(4500);
    expect(second.rate).toBe(1);
  });

  it('ends a beat mix at once on pause, seek and Next, with rate 1 and the full volume', async () => {
    for (const action of ['pause', 'seek', 'next'] as const) {
      const { t, first, second } = await playing(40);
      t.mixer.armBeat(plan);
      t.advance(3000);
      expect(second.rate).not.toBe(1);
      if (action === 'pause') t.mixer.pause();
      if (action === 'seek') t.mixer.seekTo(30);
      if (action === 'next') t.mixer.next();
      expect(second.rate).toBe(1);
      expect(first.calls).toContain('release');
      if (action !== 'next') expect(second.volume).toBe(1);
      expect(t.ticking()).toBe(false);
      expect(t.logs.some((l) => l.event === 'mix-cancel')).toBe(true);
    }
  });

  it('ends the ramp at once on pause', async () => {
    const { t, second } = await playing();
    t.mixer.armBeat(plan);
    t.advance(1500 + 8000 + 1000);
    expect(second.rate).toBeGreaterThan(1);
    t.mixer.pause();
    expect(second.rate).toBe(1);
    expect(t.ticking()).toBe(false);
  });

  it('does not arm a start that has passed, and a disarmed start never fires', async () => {
    const { t, second } = await playing();
    expect(t.mixer.armBeat({ ...plan, startA: 182 })).toBe(false);
    expect(t.logs.some((l) => l.event === 'mix-late')).toBe(true);
    expect(t.mixer.armBeat(plan)).toBe(true);
    t.mixer.seekTo(10);
    expect(t.mixer.beatArmed).toBe(false);
    t.advance(3000);
    expect(second.playing).toBe(false);
  });

  it('falls back to the plain crossfade when no song is cued', async () => {
    const t = setup();
    await t.mixer.load(a, b, 0, true);
    expect(t.mixer.armBeat(plan)).toBe(false);
  });
});

describe('AudioMixer: phase mix and plain crossfade at a point', () => {
  /** A at 100 BPM (beats every 0.6 s), playing from 280 s; B cued at its first beat, 0.416 s. */
  async function playing(cueAt: number, delayMs = 0, from = 280) {
    const t = setup();
    await t.mixer.load(a, null, 0, true);
    t.mixer.setNext(b, true, cueAt);
    const [first, second] = t.decks;
    if (!first || !second) throw new Error('two decks');
    first.duration = 291;
    first.position = from;
    first.play();
    second.startDelayMs = delayMs;
    return { t, first, second };
  }

  const phase = { kind: 'phase' as const, startA: 282, seconds: 1.2, startB: 0.416, periodA: 0.6 };

  it('starts the next song at rate 1 with its beat on the planned beat, and crosses over the short overlap', async () => {
    const { t, first, second } = await playing(0.416);
    expect(t.mixer.armMix(phase)).toBe(true);
    t.advance(1950);
    expect(second.playing).toBe(false);
    t.advance(50);
    expect(second.playing).toBe(true);
    expect(t.mixer.currentKey).toBe('b');
    // The next song's beat sits on the current song's beat: the two run together from there.
    t.advance(300);
    expect(second.precisePosition() - 0.416).toBeCloseTo(first.precisePosition() - 282, 2);
    t.advance(300);
    expect(first.volume).toBeCloseTo(Math.SQRT1_2, 1);
    t.advance(700);
    expect(first.calls).toContain('release');
    expect(second.volume).toBe(1);
    // No rate change at any time, and nothing left ticking.
    expect(second.rates.every((r) => r === 1)).toBe(true);
    expect(t.ticking()).toBe(false);
    expect(t.logs.find((l) => l.event === 'mix-start')?.data).toMatchObject({ kind: 'phase', rate: 1, beats: 2 });
  });

  it('learns the start delay from a phase mix, so the next one starts earlier', async () => {
    const one = await playing(0.416, 80);
    one.t.mixer.armMix(phase);
    one.t.advance(2600);
    const first = one.t.logs.find((l) => l.event === 'mix-first');
    expect(first?.data).toMatchObject({ kind: 'phase' });
    expect(first?.data.errorMs).toBeLessThanOrEqual(-60);
    expect(first?.data.lagMs).toBeGreaterThanOrEqual(60);
    expect(first?.data.lagMs).toBeLessThanOrEqual(80);
    // Only one reading: no lock, no nudges.
    expect(one.t.logs.filter((l) => l.event === 'mix-first')).toHaveLength(1);
    expect(one.t.logs.some((l) => l.event === 'mix-lock')).toBe(false);
  });

  it('does not run a phase mix that is late, and falls back cleanly', async () => {
    const { t, second } = await playing(0.416, 0, 282.1);
    expect(t.mixer.armMix(phase)).toBe(false);
    expect(t.logs.find((l) => l.event === 'mix-late')?.data).toMatchObject({ kind: 'phase' });
    expect(t.mixer.beatArmed).toBe(false);
    // The plain overlap still works.
    expect(t.mixer.startOverlap(4)).toBe(true);
    expect(second.playing).toBe(true);
  });

  it('ends a phase mix at once on pause, with the full volume', async () => {
    const { t, first, second } = await playing(0.416);
    t.mixer.armMix(phase);
    t.advance(2300);
    t.mixer.pause();
    expect(first.calls).toContain('release');
    expect(second.volume).toBe(1);
    expect(second.rate).toBe(1);
    expect(t.ticking()).toBe(false);
    expect(t.logs.find((l) => l.event === 'mix-cancel')?.data).toMatchObject({ kind: 'phase', state: null });
  });

  it('starts a plain crossfade at a point from the music, with the next song at an offset', async () => {
    const { t, first, second } = await playing(8, 0, 270);
    expect(second.position).toBe(8);
    expect(t.mixer.armMix({ kind: 'point', startA: 272, seconds: 6, startB: 8 })).toBe(true);
    t.advance(2000);
    expect(second.playing).toBe(true);
    expect(second.precisePosition()).toBeCloseTo(8, 1);
    t.advance(3000);
    expect(first.volume).toBeCloseTo(Math.SQRT1_2, 1);
    expect(second.volume).toBeCloseTo(Math.SQRT1_2, 1);
    t.advance(3000);
    expect(first.calls).toContain('release');
    expect(second.volume).toBe(1);
    expect(second.rates.every((r) => r === 1)).toBe(true);
  });

  it('still starts a plain crossfade a little late, at once', async () => {
    const { t, second } = await playing(8, 0, 272.5);
    expect(t.mixer.armMix({ kind: 'point', startA: 272, seconds: 6, startB: 8 })).toBe(true);
    t.advance(50);
    expect(second.playing).toBe(true);
    // A late start teaches no delay.
    t.advance(1000);
    expect(t.logs.some((l) => l.event === 'mix-first')).toBe(false);
  });
});
