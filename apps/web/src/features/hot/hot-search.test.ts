import { describe, expect, it } from 'vitest';
import { followedBoard, HOT_PAGE_LIMIT, hotWindowLabel, resolveHotSearch, toHotParams, validateHotSearch } from './hot-search';

describe('validateHotSearch (/hot URL search params)', () => {
  it.each<{ name: string; raw: Record<string, unknown>; expected: unknown }>([
    { name: 'nothing', raw: {}, expected: { q: undefined, window: undefined, board: undefined } },
    { name: 'every filter', raw: { q: ' 雑談 ', window: '7d', board: 'news' }, expected: { q: '雑談', window: '7d', board: 'news' } },
    { name: 'a blank keyword is none', raw: { q: '   ' }, expected: { q: undefined, window: undefined, board: undefined } },
    { name: 'a keyword over 200 characters is dropped', raw: { q: 'x'.repeat(201) }, expected: { q: undefined, window: undefined, board: undefined } },
    { name: 'an unknown window and a bad board are dropped', raw: { window: '2h', board: 'NEWS' }, expected: { q: undefined, window: undefined, board: undefined } },
    { name: 'a number keyword is dropped', raw: { q: 3 }, expected: { q: undefined, window: undefined, board: undefined } },
  ])('$name', ({ raw, expected }) => {
    expect(validateHotSearch(raw)).toEqual(expected);
  });
});

describe('resolveHotSearch', () => {
  it('fills in the 24h window and keeps the rest', () => {
    expect(resolveHotSearch({})).toEqual({ window: '24h' });
    expect(resolveHotSearch({ q: 'a', window: '1h', board: 'news' as never })).toEqual({ q: 'a', window: '1h', board: 'news' });
  });
});

describe('toHotParams', () => {
  it('asks for 50 threads with only the filters that are set', () => {
    expect(HOT_PAGE_LIMIT).toBe(50);
    expect(toHotParams({ window: '24h' })).toStrictEqual({ window: '24h', limit: 50 });
    expect(toHotParams({ window: '7d', q: 'abc', board: 'news' as never })).toStrictEqual({ window: '7d', limit: 50, query: 'abc', board: 'news' });
  });
});

describe('followedBoard', () => {
  it.each<{ name: string; search: Parameters<typeof followedBoard>[0]; expected: string | undefined }>([
    { name: 'every board: no room', search: { window: '24h' }, expected: undefined },
    { name: 'one board: its room', search: { window: '24h', board: 'news' as never }, expected: 'news' },
    { name: 'one board with a keyword: none (each refetch spends a search)', search: { window: '24h', board: 'news' as never, q: 'a' }, expected: undefined },
  ])('$name', ({ search, expected }) => {
    expect(followedBoard(search)).toBe(expected);
  });
});

describe('hotWindowLabel', () => {
  it.each([
    ['1h', '1時間'],
    ['24h', '24時間'],
    ['7d', '7日'],
  ] as const)('%s → %s', (window, label) => {
    expect(hotWindowLabel(window)).toBe(label);
  });
});
