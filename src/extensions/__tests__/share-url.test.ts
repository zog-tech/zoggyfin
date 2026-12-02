import { parseDetail, readEntry } from '../feeds';
import { readShareUrl } from '../feeds/entry';

const base = 'https://media.example.org';

describe('readShareUrl', () => {
  it('keeps https and http URLs', () => {
    expect(readShareUrl('https://example.org/watch?v=abc')).toBe('https://example.org/watch?v=abc');
    expect(readShareUrl('http://example.org/a')).toBe('http://example.org/a');
  });

  it('drops anything else', () => {
    expect(readShareUrl('javascript:alert(1)')).toBeUndefined();
    expect(readShareUrl('ftp://example.org/a')).toBeUndefined();
    expect(readShareUrl('/watch?v=abc')).toBeUndefined();
    expect(readShareUrl('https://user:pw@example.org/')).toBeUndefined();
    expect(readShareUrl('https://user@example.org/')).toBeUndefined();
    expect(readShareUrl('')).toBeUndefined();
    expect(readShareUrl(42)).toBeUndefined();
    expect(readShareUrl(null)).toBeUndefined();
    expect(readShareUrl({})).toBeUndefined();
    expect(readShareUrl(`https://example.org/${'a'.repeat(1000)}`)).toBeUndefined();
  });

  it('accepts 1000 characters', () => {
    const url = `https://example.org/${'a'.repeat(980)}`;
    expect(url).toHaveLength(1000);
    expect(readShareUrl(url)).toBe(url);
  });
});

describe('shareUrl in feeds', () => {
  it('an entry keeps a good shareUrl, on any origin', () => {
    expect(readEntry({ id: 'e', title: 'T', shareUrl: 'https://example.org/watch?v=abc' }, 0, base)?.shareUrl).toBe('https://example.org/watch?v=abc');
  });

  it('an entry with a bad shareUrl stays, without it', () => {
    const e = readEntry({ id: 'e', title: 'T', shareUrl: 'javascript:alert(1)' }, 0, base);
    expect(e).not.toBeNull();
    expect(e?.shareUrl).toBeUndefined();
  });

  it('a detail keeps or drops shareUrl', () => {
    expect(parseDetail({ title: 'T', shareUrl: 'https://example.org/watch?v=abc' }, base).shareUrl).toBe('https://example.org/watch?v=abc');
    const bad = parseDetail({ title: 'T', shareUrl: 'https://u:p@example.org/' }, base);
    expect(bad.title).toBe('T');
    expect(bad.shareUrl).toBeUndefined();
  });
});
