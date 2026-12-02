/**
 * iOS and Android: React Native's own fetch gives no body stream, so the
 * request goes through `expo/fetch`, which streams. Its native module is
 * part of the `expo` package of every binary on this SDK; it is still loaded
 * only when present, so an update never needs a module a binary lacks. With
 * no stream the analysis does not run (the plain crossfade applies): a
 * whole song would cost too much data.
 */
import { requireOptionalNativeModule } from 'expo';

import { fetchCapped, type PcmFetchOptions, type StreamFetch } from './pcm-read';

let streamFetch: Promise<StreamFetch | null> | null = null;

function loadFetch(): Promise<StreamFetch | null> {
  streamFetch ??= (async () => {
    if (!requireOptionalNativeModule('ExpoFetchModule')) return null;
    try {
      const mod = await import('expo/fetch');
      return mod.fetch as unknown as StreamFetch;
    } catch {
      return null;
    }
  })();
  return streamFetch;
}

export async function fetchPcm(url: string, o: PcmFetchOptions): Promise<Uint8Array | null> {
  const f = await loadFetch();
  return f ? fetchCapped(f, url, o) : null;
}
