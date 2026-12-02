/** The capped PCM read and the PCM piece URL. */
import { pcmPieceUrl } from '../../stream-url';
import { type ChunkReader, fetchCapped, readCapped, type StreamFetch } from '../pcm-read';

function reader(chunks: number[]): ChunkReader & { cancelled: boolean; reads: number } {
  const list = chunks.map((n) => new Uint8Array(n).fill(1));
  const r = {
    cancelled: false,
    reads: 0,
    async read() {
      r.reads += 1;
      const value = list.shift();
      return value ? { done: false, value } : { done: true };
    },
    async cancel() {
      r.cancelled = true;
    },
  };
  return r;
}

describe('readCapped', () => {
  it('stops at the cap and cancels the stream', async () => {
    const r = reader([400, 400, 400, 400]);
    const out = await readCapped(r, 1000);
    expect(out.length).toBe(1000);
    expect(r.reads).toBe(3);
    expect(r.cancelled).toBe(true);
  });

  it('reads a body that ends before the cap', async () => {
    const r = reader([10, 0, 20]);
    expect((await readCapped(r, 1000)).length).toBe(30);
    expect(r.cancelled).toBe(false);
  });
});

describe('fetchCapped', () => {
  it('gives null for an error answer or a failed request, and aborts the request at the end', async () => {
    const signals: AbortSignal[] = [];
    const notFound: StreamFetch = async (_url, init) => {
      signals.push(init.signal);
      return { ok: false, status: 404, body: null };
    };
    expect(await fetchCapped(notFound, 'u', { maxBytes: 10, timeoutMs: 1000 })).toBeNull();
    expect(signals[0]?.aborted).toBe(true);
    const failing: StreamFetch = async () => {
      throw new Error('offline');
    };
    expect(await fetchCapped(failing, 'u', { maxBytes: 10, timeoutMs: 1000 })).toBeNull();
    const ok: StreamFetch = async () => ({ ok: true, status: 200, body: { getReader: () => reader([8, 8]) } });
    expect((await fetchCapped(ok, 'u', { maxBytes: 10, timeoutMs: 1000 }))?.length).toBe(10);
  });
});

describe('pcmPieceUrl', () => {
  const server = { baseUrl: 'https://demo.jellyfin.org/stable', token: 'tok', deviceId: 'dev1' };

  it('asks for 16-bit mono PCM at 11025 Hz from a start, in its own play session', () => {
    const url = pcmPieceUrl(server, 'item1', { startSeconds: 135.5, playSessionId: 'ps1' });
    expect(url.startsWith('https://demo.jellyfin.org/stable/Audio/item1/stream.wav?')).toBe(true);
    for (const part of ['AudioCodec=pcm_s16le', 'AudioSampleRate=11025', 'AudioChannels=1', 'StartTimeTicks=1355000000', 'PlaySessionId=ps1', 'DeviceId=dev1', 'ApiKey=tok']) {
      expect(url).toContain(part);
    }
    expect(pcmPieceUrl(server, 'item1', { startSeconds: 0, playSessionId: 'ps1' })).not.toContain('StartTimeTicks');
  });
});
