/**
 * Reads the start of a streamed body and stops: the Auto mix analysis needs
 * about 45 s of a song, about 1 MB, never the whole song. The caller aborts
 * the request when this returns, so the server stops sending.
 *
 * Pure (any `ReadableStream` reader), so it is unit-tested.
 */

/** What `readCapped` needs from a stream reader. */
export interface ChunkReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
}

/** The first `maxBytes` of the body (fewer when it ends sooner). */
export async function readCapped(reader: ChunkReader, maxBytes: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.length) continue;
      const take = value.length > maxBytes - total ? value.subarray(0, maxBytes - total) : value;
      chunks.push(take);
      total += take.length;
    }
  } finally {
    if (total >= maxBytes) void reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export interface PcmFetchOptions {
  maxBytes: number;
  timeoutMs: number;
}

/** A fetch whose answer has a readable body: the browser's, or expo/fetch on iOS and Android. */
export type StreamFetch = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; body: { getReader(): ChunkReader } | null }>;

/** Fetches the start of a PCM stream with a size cap and a time limit. Null on any failure. Never throws. */
export async function fetchCapped(fetchFn: StreamFetch, url: string, o: PcmFetchOptions): Promise<Uint8Array | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs);
  try {
    const res = await fetchFn(url, { signal: ctl.signal });
    if (!res.ok || !res.body) return null;
    return await readCapped(res.body.getReader(), o.maxBytes);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    // The server stops a transcode whose request has gone.
    ctl.abort();
  }
}
