/**
 * The web and the Mac app: the browser's fetch streams the body, so the
 * analysis reads about 45 s of PCM and then aborts the request.
 */
import { fetchCapped, type PcmFetchOptions, type StreamFetch } from './pcm-read';

export async function fetchPcm(url: string, o: PcmFetchOptions): Promise<Uint8Array | null> {
  if (typeof fetch !== 'function' || typeof AbortController === 'undefined') return null;
  return fetchCapped(fetch as unknown as StreamFetch, url, o);
}
