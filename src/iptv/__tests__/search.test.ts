import { buildSearchIndex, buildSearchIndexInSteps } from '../search';
import type { Channel } from '../types';

describe('buildSearchIndexInSteps', () => {
  const many = Array.from({ length: 4500 }, (_, i) => ({ id: `c${i}`, name: `Chaîne ${i % 7 === 0 ? 'News' : 'Sport'} ${i}`, number: i % 3 ? i : undefined }) as unknown as Channel);

  it('builds the same index as buildSearchIndex, with a yield between steps', async () => {
    let yields = 0;
    const index = await buildSearchIndexInSteps(many, async () => {
      yields++;
    }, () => false, 1000);
    expect(yields).toBe(4);
    expect(index).toEqual(buildSearchIndex(many));
  });

  it('stops when the list is stale', async () => {
    let yields = 0;
    const index = await buildSearchIndexInSteps(many, async () => {
      yields++;
    }, () => yields >= 2, 1000);
    expect(index).toBeNull();
    expect(yields).toBe(2);
  });

  it('does not yield for a list of one step', async () => {
    const yieldNow = jest.fn(async () => undefined);
    const index = await buildSearchIndexInSteps(many.slice(0, 10), yieldNow);
    expect(yieldNow).not.toHaveBeenCalled();
    expect(index?.folded).toHaveLength(10);
  });
});
