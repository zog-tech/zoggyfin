/** The saved Auto mix analyses. */
import { cacheGet, cachePut, EMPTY_CACHE, readCache } from '../cache';
import type { PieceBeats } from '../plan';

const piece: PieceBeats = { from: 150, to: 195, bpm: 123.45678, period: 60 / 123.45678, beat: 150.1234, confidence: 0.876, soundStart: 150, soundEnd: 194.5, fadeStart: 190 };

describe('automix cache', () => {
  it('saves and reads back the two parts of a song per account', () => {
    let c = cachePut(EMPTY_CACHE, 's1:u1', 'song', 'outro', piece, 1);
    c = cachePut(c, 's1:u1', 'song', 'intro', null, 2);
    const got = cacheGet(c, 's1:u1', 'song');
    expect(got?.intro).toBeNull();
    expect(got?.outro?.bpm).toBeCloseTo(123.4568, 4);
    expect(got?.outro?.period).toBeCloseTo(60 / 123.4568, 6);
    expect(got?.outro?.beat).toBe(150.123);
    expect(cacheGet(c, 's1:u2', 'song')).toBeNull();
    expect(EMPTY_CACHE.songs).toEqual({});
  });

  it('keeps only the newest songs past the cap', () => {
    let c = EMPTY_CACHE;
    for (let i = 0; i < 5; i++) c = cachePut(c, 'a', `s${i}`, 'intro', piece, i, 3);
    expect(Object.keys(c.songs)).toEqual(['a|s2', 'a|s3', 'a|s4']);
    // A song saved again is new again.
    c = cachePut(c, 'a', 's2', 'outro', piece, 10, 3);
    c = cachePut(c, 'a', 's5', 'intro', piece, 11, 3);
    expect(Object.keys(c.songs).sort()).toEqual(['a|s2', 'a|s4', 'a|s5']);
  });

  it('survives a JSON round trip, and reads bad data as empty without throwing', () => {
    const c = cachePut(EMPTY_CACHE, 'a', 'x', 'intro', piece, 1);
    expect(readCache(JSON.parse(JSON.stringify(c)))).toEqual(c);
    expect(readCache(null)).toEqual(EMPTY_CACHE);
    expect(readCache('text')).toEqual(EMPTY_CACHE);
    expect(readCache({ v: 2, songs: {} })).toEqual(EMPTY_CACHE);
    const mixed = readCache({ v: 1, songs: { good: { t: 1, i: null }, bad1: { t: 'x' }, bad2: { t: 1, o: [1, 2] }, bad3: null, bad4: { t: 1, i: [1, 2, 0, 4, 5, 6, 7, 8] } } });
    expect(Object.keys(mixed.songs)).toEqual(['good']);
  });
});
