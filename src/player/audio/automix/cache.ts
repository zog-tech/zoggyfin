/**
 * The saved Auto mix analyses: per account and song, the beat grid of the
 * start ("intro") and of the end ("outro"). The PCM is never saved, only
 * these few numbers (the grid and the loudness points), so a song is
 * fetched and analysed once.
 *
 * The shape is versioned (`v: 2`, MMKV key `audio.automix.v2`). Version 1
 * (`audio.automix.v1`) had no loudness points: it is dropped (`OLD_CACHE_KEYS`),
 * and its songs are analysed again. The reader never throws: a wrong shape, a
 * wrong version or a bad entry is dropped.
 * At most `CACHE_CAP` songs are kept; the oldest go first.
 *
 * A part is `undefined` when it was never analysed, and `null` when it was
 * analysed and gave nothing (a piece too short).
 *
 * Pure, so it is unit-tested.
 */
import type { PieceBeats } from './plan';

export const CACHE_KEY = 'audio.automix.v2';
/** Older versions, removed when the cache is first read. */
export const OLD_CACHE_KEYS = ['audio.automix.v1'] as const;
export const CACHE_CAP = 2000;

/** A piece as numbers: from, to, bpm, beat, confidence, soundStart, soundEnd, fadeStart, quietStart, fullStart. */
type StoredPiece = [number, number, number, number, number, number, number, number, number, number];

interface StoredSong {
  /** When it was saved (ms). */
  t: number;
  i?: StoredPiece | null;
  o?: StoredPiece | null;
}

export interface AutomixCache {
  v: 2;
  /** By `<account>|<itemId>`. */
  songs: Record<string, StoredSong>;
}

export interface SongBeats {
  intro?: PieceBeats | null;
  outro?: PieceBeats | null;
}

export type Part = 'intro' | 'outro';

export const EMPTY_CACHE: AutomixCache = { v: 2, songs: {} };

function keyOf(account: string, itemId: string): string {
  return `${account}|${itemId}`;
}

function validPiece(x: unknown): x is StoredPiece {
  return Array.isArray(x) && x.length === 10 && x.every((n) => typeof n === 'number' && Number.isFinite(n)) && (x[2] as number) > 0;
}

function validPart(x: unknown): boolean {
  return x === undefined || x === null || validPiece(x);
}

/** The saved cache, or an empty one. Never throws. */
export function readCache(raw: unknown): AutomixCache {
  if (!raw || typeof raw !== 'object') return EMPTY_CACHE;
  const r = raw as { v?: unknown; songs?: unknown };
  if (r.v !== 2 || !r.songs || typeof r.songs !== 'object') return EMPTY_CACHE;
  const songs: Record<string, StoredSong> = {};
  for (const [key, value] of Object.entries(r.songs as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const s = value as { t?: unknown; i?: unknown; o?: unknown };
    if (typeof s.t !== 'number' || !validPart(s.i) || !validPart(s.o)) continue;
    songs[key] = s as StoredSong;
  }
  return { v: 2, songs };
}

function toPiece(p: StoredPiece): PieceBeats {
  const [from, to, bpm, beat, confidence, soundStart, soundEnd, fadeStart, quietStart, fullStart] = p;
  return { from, to, bpm, period: 60 / bpm, beat, confidence, soundStart, soundEnd, fadeStart, quietStart, fullStart };
}

function r3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

function fromPiece(p: PieceBeats): StoredPiece {
  return [r3(p.from), r3(p.to), Math.round(p.bpm * 10_000) / 10_000, r3(p.beat), Math.round(p.confidence * 100) / 100, r3(p.soundStart), r3(p.soundEnd), r3(p.fadeStart), r3(p.quietStart), r3(p.fullStart)];
}

/** What is saved for a song, or null when nothing is. */
export function cacheGet(c: AutomixCache, account: string, itemId: string): SongBeats | null {
  const s = c.songs[keyOf(account, itemId)];
  if (!s) return null;
  const out: SongBeats = {};
  if (s.i !== undefined) out.intro = s.i ? toPiece(s.i) : null;
  if (s.o !== undefined) out.outro = s.o ? toPiece(s.o) : null;
  return out;
}

/** The cache with one part of a song saved (a new object). The oldest songs go past `cap`. */
export function cachePut(c: AutomixCache, account: string, itemId: string, part: Part, piece: PieceBeats | null, now: number, cap = CACHE_CAP): AutomixCache {
  const key = keyOf(account, itemId);
  const old = c.songs[key];
  const song: StoredSong = { ...old, t: now, [part === 'intro' ? 'i' : 'o']: piece ? fromPiece(piece) : null };
  const songs: Record<string, StoredSong> = { ...c.songs };
  delete songs[key];
  songs[key] = song;
  const keys = Object.keys(songs);
  if (keys.length > cap) {
    keys.sort((x, y) => (songs[x]?.t ?? 0) - (songs[y]?.t ?? 0));
    for (const k of keys.slice(0, keys.length - cap)) delete songs[k];
  }
  return { v: 2, songs };
}
