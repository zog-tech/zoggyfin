/**
 * The loudness of a short piece of a song (about 45 s of PCM), for "Auto
 * mix" (`plan.ts`): where the end of a song gets quiet, and where the start
 * of a song becomes full. The change of song then follows the music, not the
 * clock: the overlap ends before the quiet tail of the current song, and the
 * next song starts after its quiet lead-in.
 *
 * - The envelope is the level (dB) of each frame of `FRAME_S` (100 ms).
 * - The reference level is the median of the loud frames: the frames within
 *   `LOUD_RANGE_DB` of the piece's 95th percentile. Silence and a long quiet
 *   part do not pull it down.
 * - "Quiet" is `QUIET_DB` (14 dB) or more under the reference, on a level
 *   smoothed over about 1 s (a gap between two drum hits is not quiet).
 * - `quietStart`: from here to the end of the piece the level stays quiet
 *   (a fade-out, a quiet ending, trailing silence). The end of the piece when
 *   the music is loud to the end.
 * - `fullStart`: the first time the level is not quiet (smoothed over about
 *   0.5 s). 0 when the piece has no loud frame.
 *
 * The smoothing is centred, so both points lean towards the loud music: the
 * quiet tail starts a little later and the full start comes a little earlier
 * than the true edge. Loud music is never in what they skip.
 *
 * Pure, so it is unit-tested.
 */

export const FRAME_S = 0.1;
export const QUIET_DB = 14;
const LOUD_RANGE_DB = 20;
/** A frame at this level or lower is digital silence: never a loud frame. */
const SILENCE_DB = -90;
const TAIL_SMOOTH_S = 1;
const START_SMOOTH_S = 0.5;

/** The samples in one frame (the frame is a little shorter than `frameS` when it does not divide). */
function frameBlock(sampleRate: number, frameS: number): number {
  return Math.max(1, Math.floor(sampleRate * frameS));
}

/** The level (dB) of each frame. */
export function loudnessEnvelope(samples: Float32Array, sampleRate: number, frameS = FRAME_S): Float32Array {
  const block = frameBlock(sampleRate, frameS);
  const count = Math.floor(samples.length / block);
  const db = new Float32Array(count);
  for (let f = 0; f < count; f++) {
    let s = 0;
    for (let i = f * block; i < (f + 1) * block; i++) {
      const v = samples[i] as number;
      s += v * v;
    }
    db[f] = 10 * Math.log10(s / block + 1e-12);
  }
  return db;
}

/** The median of the loud frames, or null when the piece is silent. */
export function referenceLevel(db: Float32Array): number | null {
  const sounding = Array.from(db).filter((x) => x > SILENCE_DB);
  if (!sounding.length) return null;
  sounding.sort((x, y) => x - y);
  const top = sounding[Math.min(sounding.length - 1, Math.floor(sounding.length * 0.95))] as number;
  const loud = sounding.filter((x) => x >= top - LOUD_RANGE_DB);
  return loud[Math.floor(loud.length / 2)] as number;
}

/** The level smoothed over `frames` frames (centred), averaged as power. */
function smooth(db: Float32Array, frames: number): Float32Array {
  const half = Math.max(0, Math.floor(frames / 2));
  const out = new Float32Array(db.length);
  for (let f = 0; f < db.length; f++) {
    let p = 0;
    let n = 0;
    for (let i = Math.max(0, f - half); i <= Math.min(db.length - 1, f + half); i++) {
      p += Math.pow(10, (db[i] as number) / 10);
      n += 1;
    }
    out[f] = 10 * Math.log10(p / n + 1e-12);
  }
  return out;
}

export interface LoudnessPoints {
  /** Seconds into the piece: from here the level stays quiet to the end. */
  quietStart: number;
  /** Seconds into the piece: the level is full from here. */
  fullStart: number;
}

/** The quiet tail and the full start of a piece, from its envelope. */
export function loudnessPointsOf(db: Float32Array, frameS = FRAME_S): LoudnessPoints {
  const length = db.length * frameS;
  const ref = referenceLevel(db);
  if (ref === null) return { quietStart: length, fullStart: 0 };
  const threshold = ref - QUIET_DB;
  const tail = smooth(db, Math.round(TAIL_SMOOTH_S / frameS));
  let quietFrame = db.length;
  for (let f = db.length - 1; f >= 0; f--) {
    if ((tail[f] as number) >= threshold) break;
    quietFrame = f;
  }
  const head = smooth(db, Math.round(START_SMOOTH_S / frameS));
  let fullFrame = 0;
  for (let f = 0; f < db.length; f++) {
    if ((head[f] as number) >= threshold) {
      fullFrame = f;
      break;
    }
  }
  return { quietStart: quietFrame * frameS, fullStart: fullFrame * frameS };
}

/** The quiet tail and the full start of a piece of PCM. */
export function loudnessPoints(samples: Float32Array, sampleRate: number): LoudnessPoints {
  return loudnessPointsOf(loudnessEnvelope(samples, sampleRate), frameBlock(sampleRate, FRAME_S) / sampleRate);
}
