/**
 * The YouTube link of an item that a server plugin took from YouTube. The
 * plugin stores the 11-character video Id in `ProviderIds` under "YouTube".
 * Servers differ in the case of provider keys, so the key is matched without
 * regard to case. Pure, so it is unit-tested. It never throws.
 */

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function youtubeLink(item: { ProviderIds?: Record<string, string | null | undefined> | null } | null | undefined): string | null {
  try {
    const ids = item?.ProviderIds;
    if (!ids || typeof ids !== 'object') return null;
    for (const [key, value] of Object.entries(ids)) {
      if (key.toLowerCase() === 'youtube' && typeof value === 'string' && VIDEO_ID.test(value)) {
        return `https://www.youtube.com/watch?v=${value}`;
      }
    }
    return null;
  } catch {
    return null;
  }
}
