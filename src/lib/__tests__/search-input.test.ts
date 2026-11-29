import { createSearchInput } from '../search-input';

function setup(delayMs = 100) {
  const queries: string[] = [];
  const hasText: boolean[] = [];
  const input = createSearchInput({ delayMs, onQuery: (q) => queries.push(q), onHasText: (h) => hasText.push(h) });
  return { input, queries, hasText };
}

describe('createSearchInput', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('sends the query once, after the delay without a key press', () => {
    const { input, queries } = setup();
    input.change('b');
    jest.advanceTimersByTime(50);
    input.change('bb');
    jest.advanceTimersByTime(50);
    input.change('bbc');
    expect(queries).toEqual([]);
    jest.advanceTimersByTime(100);
    expect(queries).toEqual(['bbc']);
  });

  it('tells hasText only when it changes, not on every key press', () => {
    const { input, hasText } = setup();
    input.change('b');
    input.change('bb');
    input.change('bbc');
    input.change('');
    input.change('x');
    expect(hasText).toEqual([true, false, true]);
  });

  it('treats spaces as no text', () => {
    const { input, hasText, queries } = setup();
    input.change('   ');
    expect(hasText).toEqual([false]);
    // The first empty query is sent, so the page can rely on it.
    expect(queries).toEqual(['']);
  });

  it('sends an empty query at once when the field empties', () => {
    const { input, queries } = setup();
    input.change('news');
    jest.advanceTimersByTime(100);
    input.change('new');
    input.change('');
    expect(queries).toEqual(['news', '']);
    // The pending "new" never arrives.
    jest.advanceTimersByTime(500);
    expect(queries).toEqual(['news', '']);
  });

  it('does not send the same query again', () => {
    const { input, queries } = setup();
    input.change('news');
    jest.advanceTimersByTime(100);
    input.change('news ');
    jest.advanceTimersByTime(100);
    expect(queries).toEqual(['news']);
  });

  it('now() sends the pending text at once', () => {
    const { input, queries } = setup();
    input.change('sport');
    input.now();
    expect(queries).toEqual(['sport']);
    jest.advanceTimersByTime(500);
    expect(queries).toEqual(['sport']);
  });

  it('cancel() drops a pending query', () => {
    const { input, queries } = setup();
    input.change('sport');
    input.cancel();
    jest.advanceTimersByTime(500);
    expect(queries).toEqual([]);
    expect(input.text()).toBe('sport');
  });
});
