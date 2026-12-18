import { describe, expect, it } from 'vitest';
import { homeTabOf, tabSearch, validateHomeSearch } from './home-tab';

describe('the top page tab in the URL', () => {
  it.each<{ raw: Record<string, unknown>; expected: unknown }>([
    { raw: {}, expected: { tab: undefined } },
    { raw: { tab: 'boards' }, expected: { tab: 'boards' } },
    { raw: { tab: 'hot' }, expected: { tab: 'hot' } },
    { raw: { tab: 'other' }, expected: { tab: undefined } },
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
});
