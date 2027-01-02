import { describe, expect, it } from 'vitest';
import type { BoardSlug } from '@bot-2ch/domain/model';
import {
  boardOptions,
  followedBoard,
  HOT_PAGE_LIMIT,
  hotListLabel,
  hotWindowLabel,
  isKeywordTooLong,
  resolveHotSearch,
  sortFromSelection,
  sortSearch,
  toHotParams,
  validateHotSearch,
} from './hot-search';

describe('validateHotSearch (/hot URL search params)', () => {
  it.each<{ name: string; raw: Record<string, unknown>; expected: unknown }>([
    { name: 'nothing', raw: {}, expected: { q: undefined, window: undefined, board: undefined, sort: undefined } },
    { name: 'every filter', raw: { q: ' 雑談 ', window: '7d', board: 'news', sort: 'latest' }, expected: { q: '雑談', window: '7d', board: 'news', sort: 'latest' } },
    { name: 'an unknown sort is dropped', raw: { sort: 'new' }, expected: { q: undefined, window: undefined, board: undefined, sort: undefined } },
    { name: 'a blank keyword is none', raw: { q: '   ' }, expected: { q: undefined, window: undefined, board: undefined, sort: undefined } },
    { name: 'a keyword over 200 characters stays, for the box', raw: { q: 'x'.repeat(201) }, expected: { q: 'x'.repeat(201), window: undefined, board: undefined, sort: undefined } },
    { name: 'an unknown window and a bad board are dropped', raw: { window: '2h', board: 'NEWS' }, expected: { q: undefined, window: undefined, board: undefined, sort: undefined } },
    { name: 'a number is read as text (the router parses ?q=2026)', raw: { q: 2026 }, expected: { q: '2026', window: undefined, board: undefined, sort: undefined } },
    { name: 'a boolean is read as text', raw: { q: true }, expected: { q: 'true', window: undefined, board: undefined, sort: undefined } },
    { name: 'a list is no keyword', raw: { q: ['a'] }, expected: { q: undefined, window: undefined, board: undefined, sort: undefined } },
  ])('$name', ({ raw, expected }) => {
    expect(validateHotSearch(raw)).toEqual(expected);
  });
});

describe('resolveHotSearch', () => {
  it('fills in the 24h window and the latest order, and keeps the rest', () => {
    expect(resolveHotSearch({})).toEqual({ window: '24h', sort: 'latest' });
    expect(resolveHotSearch({ q: 'a', window: '1h', board: 'news' as never, sort: 'latest' })).toEqual({ q: 'a', window: '1h', board: 'news', sort: 'latest' });
  });
});

describe('isKeywordTooLong', () => {
  it.each([
    ['no keyword', {}, false],
    ['200 characters', { q: 'x'.repeat(200) }, false],
    ['201 characters', { q: 'x'.repeat(201) }, true],
  ])('%s', (_name, search, expected) => {
    expect(isKeywordTooLong(search)).toBe(expected);
  });
});

describe('toHotParams', () => {
  it('asks for 50 threads with only the filters that are set', () => {
    expect(HOT_PAGE_LIMIT).toBe(50);
    expect(toHotParams({ window: '24h', sort: 'momentum' })).toStrictEqual({ window: '24h', sort: 'momentum', limit: 50 });
    expect(toHotParams({ window: '7d', sort: 'latest', q: 'abc', board: 'news' as never })).toStrictEqual({ window: '7d', sort: 'latest', limit: 50, query: 'abc', board: 'news' });
  });
});

describe('followedBoard', () => {
  it.each<{ name: string; search: Parameters<typeof followedBoard>[0]; expected: string | undefined }>([
    { name: 'every board: no room', search: { window: '24h', sort: 'momentum' }, expected: undefined },
    { name: 'one board: its room', search: { window: '24h', sort: 'momentum', board: 'news' as never }, expected: 'news' },
    { name: 'one board with a keyword: none (each refetch spends a search)', search: { window: '24h', sort: 'latest', board: 'news' as never, q: 'a' }, expected: undefined },
    { name: 'one board over a week: none (each refetch spends a search)', search: { window: '7d', sort: 'latest', board: 'news' as never }, expected: undefined },
  ])('$name', ({ search, expected }) => {
    expect(followedBoard(search)).toBe(expected);
  });
});

describe('hotWindowLabel', () => {
  it.each([
    ['1h', 'Past hour'],
    ['24h', 'Past 24 hours'],
    ['7d', 'Past 7 days'],
  ] as const)('%s → %s', (window, label) => {
    expect(hotWindowLabel(window)).toBe(label);
  });
});

describe('sortSearch / sortFromSelection (the Hot | Latest switch)', () => {
  it('keeps latest, the default, out of the URL', () => {
    expect(sortSearch('latest')).toBeUndefined();
    expect(sortSearch('momentum')).toBe('momentum');
  });

  it.each<{ name: string; keys: ReadonlySet<string | number>; expected: string | undefined }>([
    { name: 'momentum', keys: new Set(['momentum']), expected: 'momentum' },
    { name: 'latest', keys: new Set(['latest']), expected: 'latest' },
    { name: 'nothing selected', keys: new Set(), expected: undefined },
    { name: 'an unknown key', keys: new Set(['new']), expected: undefined },
  ])('$name', ({ keys, expected }) => {
    expect(sortFromSelection(keys)).toBe(expected);
  });
});

describe('hotListLabel', () => {
  it.each([
    ['momentum', '24h', 'Most active threads, past 24 hours'],
    ['momentum', '1h', 'Most active threads, past hour'],
    ['latest', '24h', 'Threads by latest post, past 24 hours'],
    ['latest', '7d', 'Threads by latest post, past 7 days'],
  ] as const)('%s over %s', (sort, window, label) => {
    expect(hotListLabel(sort, window)).toBe(label);
  });
});

describe('boardOptions (the board select)', () => {
  const news = { slug: 'news' as BoardSlug, title: 'ニュース' };
  const tech = { slug: 'tech' as BoardSlug, title: '技術' };

  it.each<{ name: string; listed: readonly { slug: BoardSlug; title: string }[]; selected?: BoardSlug; expected: unknown }>([
    { name: 'no board selected', listed: [news, tech], expected: [news, tech] },
    { name: 'a listed board', listed: [news, tech], selected: 'tech' as BoardSlug, expected: [news, tech] },
    { name: 'a board past the listed ones still shows as selected (by its slug)', listed: [news], selected: 'old' as BoardSlug, expected: [news, { slug: 'old', title: 'old' }] },
    { name: 'nothing listed', listed: [], selected: 'old' as BoardSlug, expected: [{ slug: 'old', title: 'old' }] },
  ])('$name', ({ listed, selected, expected }) => {
    expect(boardOptions(listed, selected)).toEqual(expected);
  });
});
