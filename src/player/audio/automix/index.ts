/**
 * Auto mix analyses: fetches a short PCM piece of a song from the server
 * (`stream-url.ts` `pcmPieceUrl`: about 45 s, 1 MB), finds its beats
 * (`beats.ts`) and saves the result per account and song (`cache.ts`,
 * MMKV `audio.automix.v1`). The session asks for the end of the current
 * song and the start of the next one as soon as the next one is cued, long
 * before the change.
 *
 * - One analysis at a time (`createSerialRunner`); a new wish replaces the
 *   older ones that have not started.
 * - Sign-out and an account switch make a running analysis stale (`createGate`):
 *   it stops at its next slice and saves nothing.
 * - A piece that cannot be fetched is not asked again in this app session.
 * - The analysis yields to the event loop every few milliseconds.
 * - On a phone it fetches only on Wi-Fi or Ethernet (about 2 MB per song
 *   change). On mobile data the song gets the plain crossfade, and the
 *   piece is asked again at the next change.
 *
 * It writes the player log (area `mix`): what was analysed, the tempo, the
 * confidence, the time and the size. Ids only.
 */
import { createGate, createSerialRunner } from '@/lib/async-gate';
import { shortId } from '@/lib/diag-log';
import { diag } from '@/lib/diag-store';
import { randomId } from '@/lib/id';
import { networkSource } from '@/servers/network-source';
import { readJson, writeJson } from '@/storage/json';
import { isNativeTV } from '@/platform/tv';
import { Platform } from 'react-native';

import { PCM_BYTES_PER_SECOND } from '../stream-url';
import { analyseBeats } from './beats';
import { type AutomixCache, CACHE_KEY, cacheGet, cachePut, type Part, readCache, type SongBeats } from './cache';
import { fetchPcm } from './pcm';
import { pieceOf } from './plan';
import { readWav } from './wav';

export type { SongBeats } from './cache';

/** The length of an analysed piece, in seconds. */
export const PIECE_S = 45;
/** Room for the WAV header (the server adds a LIST chunk). */
const HEADER_BYTES = 4096;
const FETCH_TIMEOUT_MS = 20_000;

export interface MixSong {
  itemId: string;
  /** The song's length in seconds. */
  duration: number;
}

/** Where the pieces come from: the signed-in account and its server. */
export interface MixSource {
  /** `<serverId>:<userId>`. */
  account: string;
  url(itemId: string, startSeconds: number, playSessionId: string): string;
  /** Ends the server's transcode of a piece that was read only in part. */
  stop(playSessionId: string): void;
}

interface Job {
  source: MixSource;
  song: MixSong;
  part: Part;
}

const isPhone = (Platform.OS === 'ios' || Platform.OS === 'android') && !isNativeTV;

/** True when a piece may be fetched now: always off phones, else only on Wi-Fi or Ethernet. */
async function networkAllows(): Promise<boolean> {
  if (!isPhone) return true;
  try {
    const net = await networkSource.snapshot();
    return net?.type === 'wifi' || net?.type === 'ethernet';
  } catch {
    return false;
  }
}

function yieldNow(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class AutomixAnalyses {
  private cache: AutomixCache | null = null;
  private wanted: Job[] = [];
  private failed = new Set<string>();
  private listeners = new Set<() => void>();
  private gate = createGate();
  private runner = createSerialRunner(() => this.drain());

  private store(): AutomixCache {
    this.cache ??= readCache(readJson<unknown>(CACHE_KEY, null));
    return this.cache;
  }

  /** What is known about a song. */
  beats(account: string, itemId: string): SongBeats | null {
    return cacheGet(this.store(), account, itemId);
  }

  /** Called after each saved analysis. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Asks for the end of `current` and the start of `next`. Replaces the wishes that have not started. */
  want(source: MixSource, current: MixSong | null, next: MixSong | null): void {
    const jobs: Job[] = [];
    const add = (song: MixSong | null, part: Part) => {
      if (!song) return;
      const known = this.beats(source.account, song.itemId);
      if (known?.[part] !== undefined || this.failed.has(`${source.account}|${song.itemId}|${part}`)) return;
      jobs.push({ source, song, part });
    };
    add(current, 'outro');
    add(next, 'intro');
    this.wanted = jobs;
    if (jobs.length) void this.runner.request().catch(() => {});
  }

  /** Sign-out or another account: drop the wishes, and the running analysis saves nothing. */
  reset(): void {
    this.wanted = [];
    this.runner.reset();
    this.gate.cancel();
  }

  private async drain(): Promise<void> {
    const token = this.gate.begin();
    for (let job = this.wanted.shift(); job; job = this.wanted.shift()) {
      if (!this.gate.current(token)) return;
      await this.analyse(job, token);
    }
  }

  private async analyse(job: Job, token: number): Promise<void> {
    const { source, song, part } = job;
    if (this.beats(source.account, song.itemId)?.[part] !== undefined) return;
    if (!(await networkAllows())) {
      diag('mix', 'skip-network', { part, item: shortId(song.itemId) });
      return;
    }
    if (!this.gate.current(token)) return;
    const start = part === 'outro' ? Math.max(0, song.duration - PIECE_S) : 0;
    const playSessionId = randomId().replace(/-/g, '');
    const began = Date.now();
    const bytes = await fetchPcm(source.url(song.itemId, start, playSessionId), {
      maxBytes: HEADER_BYTES + PIECE_S * PCM_BYTES_PER_SECOND,
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    // The start piece is cut short: the server may still be making the rest.
    if (part === 'intro') source.stop(playSessionId);
    if (!this.gate.current(token)) return;
    const pcm = bytes ? readWav(bytes) : null;
    if (!pcm) {
      this.failed.add(`${source.account}|${song.itemId}|${part}`);
      diag('mix', 'analyse-failed', { part, item: shortId(song.itemId), fetched: !!bytes });
      return;
    }
    const fetchedMs = Date.now() - began;
    const grid = await analyseBeats(pcm.samples, pcm.sampleRate, { pause: yieldNow, stopped: () => !this.gate.current(token) });
    if (!this.gate.current(token)) return;
    const piece = grid ? pieceOf(grid, start) : null;
    this.cache = cachePut(this.store(), source.account, song.itemId, part, piece, Date.now());
    writeJson(CACHE_KEY, this.cache);
    diag('mix', 'analysed', {
      part,
      item: shortId(song.itemId),
      bpm: grid ? Math.round(grid.bpm * 100) / 100 : null,
      confidence: grid ? Math.round(grid.confidence * 100) / 100 : null,
      kb: Math.round((bytes?.length ?? 0) / 1024),
      fetchMs: fetchedMs,
      ms: Date.now() - began - fetchedMs,
    });
    this.listeners.forEach((l) => l());
  }
}

let analyses: AutomixAnalyses | null = null;

/** The app's one Auto mix analysis service. */
export function automix(): AutomixAnalyses {
  analyses ??= new AutomixAnalyses();
  return analyses;
}
