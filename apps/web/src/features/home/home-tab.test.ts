import { describe, expect, it } from 'vitest';
import { homeHotSortOf, homeTabOf, tabSearch, validateHomeSearch } from './home-tab';

describe('the top page tab in the URL', () => {
  it.each<{ raw: Record<string, unknown>; expected: unknown }>([
    { raw: {}, expected: { tab: undefined, sort: undefined } },
    { raw: { tab: 'boards' }, expected: { tab: 'boards', sort: undefined } },
    { raw: { tab: 'hot' }, expected: { tab: 'hot', sort: undefined } },
    { raw: { tab: 'other' }, expected: { tab: undefined, sort: undefined } },
    { raw: { sort: 'latest' }, expected: { tab: undefined, sort: 'latest' } },
    { raw: { sort: 'momentum' }, expected: { tab: undefined, sort: 'momentum' } },
    { raw: { sort: 'new' }, expected: { tab: undefined, sort: undefined } },
  ])('validates %o', ({ raw, expected }) => {
    expect(validateHomeSearch(raw)).toEqual(expected);
  });

  it('shows 話題 unless 板 is asked for', () => {
    expect(homeTabOf({})).toBe('hot');
    expect(homeTabOf({ tab: 'boards' })).toBe('boards');
  });

  it('keeps the default out of the URL', () => {
    expect(tabSearch('hot')).toStrictEqual({ tab: undefined });
    expect(tabSearch('boards')).toStrictEqual({ tab: 'boards' });
  });

  it('orders the hot block by momentum unless latest is asked for', () => {
    expect(homeHotSortOf({})).toBe('momentum');
    expect(homeHotSortOf({ sort: 'latest' })).toBe('latest');
    expect(homeHotSortOf({ sort: 'momentum' })).toBe('momentum');
  });
});
