import type { BaseItemDto } from '@/api/types';
import { slimItem } from '@/player/audio/item';
import { actionsFor } from '@/registry/item-actions';

import { registerBuiltinItemActions } from '../builtin';
import { youtubeLink } from '../youtube-link';

const ID = 'dQw4w9WgXcQ';
const URL = `https://www.youtube.com/watch?v=${ID}`;

describe('youtubeLink', () => {
  it('builds the watch link from a valid id', () => {
    expect(youtubeLink({ ProviderIds: { YouTube: ID } })).toBe(URL);
  });
  it('matches the key without regard to case', () => {
    expect(youtubeLink({ ProviderIds: { youtube: ID } })).toBe(URL);
    expect(youtubeLink({ ProviderIds: { YOUTUBE: ID } })).toBe(URL);
  });
  it('accepts underscore and hyphen in the id', () => {
    expect(youtubeLink({ ProviderIds: { YouTube: 'a_b-c_d-e_f' } })).not.toBeNull();
  });
  it('returns null for a missing, short, long or malformed id', () => {
    expect(youtubeLink({})).toBeNull();
    expect(youtubeLink({ ProviderIds: {} })).toBeNull();
    expect(youtubeLink({ ProviderIds: { Imdb: ID } })).toBeNull();
    expect(youtubeLink({ ProviderIds: { YouTube: 'short' } })).toBeNull();
    expect(youtubeLink({ ProviderIds: { YouTube: `${ID}x` } })).toBeNull();
    expect(youtubeLink({ ProviderIds: { YouTube: 'dQw4w9WgXc!' } })).toBeNull();
    expect(youtubeLink({ ProviderIds: { YouTube: null } })).toBeNull();
  });
  it('never throws on bad input', () => {
    expect(youtubeLink(null)).toBeNull();
    expect(youtubeLink(undefined)).toBeNull();
    expect(youtubeLink({ ProviderIds: 5 as unknown as Record<string, string> })).toBeNull();
  });
});

describe('builtin.shareYoutubeLink', () => {
  registerBuiltinItemActions();
  const noop = () => undefined;
  const base = { play: noop, openItem: noop, setFavorite: async () => undefined, setPlayed: async () => undefined };
  const song = (ids?: Record<string, string>): BaseItemDto => ({ Id: '1', Name: 'Song ☁', Type: 'Audio', ProviderIds: ids });
  const ids = (item: BaseItemDto, withShare: boolean) =>
    actionsFor({ item, app: withShare ? { ...base, shareLink: noop } : base, platform: 'ios' }).map((a) => a.id);

  it('shows with a valid id and shareLink', () => {
    expect(ids(song({ YouTube: ID }), true)).toContain('builtin.shareYoutubeLink');
  });
  it('hides without shareLink (TV)', () => {
    expect(ids(song({ YouTube: ID }), false)).not.toContain('builtin.shareYoutubeLink');
  });
  it('hides without a valid id', () => {
    expect(ids(song(), true)).not.toContain('builtin.shareYoutubeLink');
    expect(ids(song({ YouTube: 'bad' }), true)).not.toContain('builtin.shareYoutubeLink');
  });
  it('shares the url and the name without the catalog mark', () => {
    const shareLink = jest.fn();
    const item = song({ YouTube: ID });
    const ctx = { item, app: { ...base, shareLink }, platform: 'ios' };
    actionsFor(ctx)
      .find((a) => a.id === 'builtin.shareYoutubeLink')
      ?.run(ctx);
    expect(shareLink).toHaveBeenCalledWith(URL, 'Song');
  });
});

describe('slimItem', () => {
  it('keeps only the YouTube provider id', () => {
    const slim = slimItem({ Id: '1', ProviderIds: { Youtube: ID, Imdb: 'tt1' } });
    expect(slim.ProviderIds).toEqual({ Youtube: ID });
    expect(youtubeLink(slim)).toBe(URL);
  });
  it('leaves it out when there is none (old saved queues)', () => {
    expect(slimItem({ Id: '1' }).ProviderIds).toBeUndefined();
    expect(slimItem({ Id: '1', ProviderIds: { Imdb: 'tt1' } }).ProviderIds).toBeUndefined();
  });
});
