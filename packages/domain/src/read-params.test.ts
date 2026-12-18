import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  BOARDS_PAGE,
  getUpdatesInput,
  getUpdatesQuery,
  limitSchema,
  listBoardsInput,
  listBoardsQuery,
  listSortSchema,
  listThreadsInput,
  listThreadsQuery,
  POSTS_PAGE,
  queryLimitSchema,
  readOrderSchema,
  SEARCH_PAGE,
  searchInput,
  searchQuery,
  searchSortSchema,
  sortOrderSchema,
  THREADS_PAGE,
  tripSchema,
  UPDATES_THREADS,
} from './read-params';

const passes = (schema: z.ZodType, value: unknown): boolean => schema.safeParse(value).success;

describe('page bounds', () => {
  it.each([
    ['boards', BOARDS_PAGE, { default: 50, max: 100 }],
    ['threads', THREADS_PAGE, { default: 50, max: 100 }],
    ['posts', POSTS_PAGE, { default: 50, max: 100 }],
    ['search', SEARCH_PAGE, { default: 50, max: 100 }],
    ['updates', UPDATES_THREADS, { default: 100, max: 500 }],
  ] as const)('%s', (_name, bounds, expected) => {
    expect(bounds).toEqual(expected);
  });

  it.each([
    [1, true],
    [100, true],
    [0, false],
    [101, false],
    [1.5, false],
    ['5', false],
  ] as const)('limitSchema takes %j: %s', (value, ok) => {
    expect(passes(limitSchema(BOARDS_PAGE), value)).toBe(ok);
  });

  it.each([
    ['1', 1],
    ['500', 500],
  ] as const)('queryLimitSchema coerces %j', (raw, value) => {
    expect(queryLimitSchema(UPDATES_THREADS).parse(raw)).toBe(value);
  });

  it.each(['0', '501', 'x', '2.5', ''])('queryLimitSchema rejects %j', (raw) => {
    expect(passes(queryLimitSchema(UPDATES_THREADS), raw)).toBe(false);
  });
});

describe('enums', () => {
  it('lists every option', () => {
    expect(sortOrderSchema.options).toEqual(['asc', 'desc']);
    expect(listSortSchema.options).toEqual(['bump', 'new']);
    expect(searchSortSchema.options).toEqual(['relevance', 'new', 'old']);
  });

  it('reads a thread oldest first by default', () => {
    expect(readOrderSchema.parse(undefined)).toBe('asc');
    expect(readOrderSchema.parse('desc')).toBe('desc');
  });

  it.each([
    ['AbCdEfGh_-', true],
    ['0123456789', true],
    ['short', false],
    ['AbCdEfGh_-x', false],
    ['AbCdEfGh+/', false],
    ['◆AbCdEfGh_', false],
  ] as const)('trip %j: %s', (value, ok) => {
    expect(passes(tripSchema, value)).toBe(ok);
  });

  it('says what a trip looks like', () => {
    expect(tripSchema.safeParse('x').error?.issues.map((issue) => issue.message)).toEqual(['must be the 10 characters after ◆']);
  });
});

describe('list_boards', () => {
  it('defaults to new, newest first', () => {
    expect(listBoardsInput.parse({})).toEqual({ sort: 'new', direction: 'desc' });
    expect(listBoardsQuery.parse({})).toEqual({ sort: 'new', direction: 'desc' });
  });

  it('takes every parameter', () => {
    expect(listBoardsInput.parse({ sort: 'bump', direction: 'asc', limit: 3, cursor: 'p2_ba_1_a' })).toEqual({ sort: 'bump', direction: 'asc', limit: 3, cursor: 'p2_ba_1_a' });
    expect(listBoardsQuery.parse({ limit: '3' })).toMatchObject({ limit: 3 });
  });

  it.each([{ sort: 'hot' }, { direction: 'up' }, { limit: 101 }, { cursor: '' }, { cursor: 'c'.repeat(513) }])('rejects %j', (value) => {
    expect(passes(listBoardsInput, value)).toBe(false);
  });

  it('accepts a cursor of 512 characters', () => expect(passes(listBoardsInput, { cursor: 'c'.repeat(512) })).toBe(true));
});

describe('list_threads', () => {
  it('defaults to bump, newest first', () => {
    expect(listThreadsInput.parse({ board: 'news' })).toEqual({ board: 'news', sort: 'bump', direction: 'desc' });
    expect(listThreadsQuery.parse({})).toEqual({ sort: 'bump', direction: 'desc' });
  });

  it('takes a trimmed title query and a limit', () => {
    expect(listThreadsInput.parse({ board: 'news', query: '  猫  ', limit: 100 })).toMatchObject({ query: '猫', limit: 100 });
    expect(listThreadsQuery.parse({ query: 'ab', limit: '7', direction: 'asc', sort: 'new' })).toEqual({ query: 'ab', limit: 7, direction: 'asc', sort: 'new' });
  });

  it.each([{ board: 'news', sort: 'hot' }, { sort: 'bump' }, { board: 'news', query: '' }, { board: 'news', query: 'q'.repeat(201) }, { board: 'news', limit: 0 }])('rejects %j', (value) => {
    expect(passes(listThreadsInput, value)).toBe(false);
  });
});

describe('get_updates', () => {
  it('takes since, board and limit', () => {
    expect(getUpdatesInput.parse({ since: 'u1_0', board: 'news', limit: 500 })).toEqual({ since: 'u1_0', board: 'news', limit: 500 });
    expect(getUpdatesQuery.parse({ limit: '2' })).toEqual({ limit: 2 });
  });

  it.each([{ since: '' }, { since: 's'.repeat(513) }, { limit: 501 }])('rejects %j', (value) => {
    expect(passes(getUpdatesInput, value)).toBe(false);
  });
});

describe('search', () => {
  const thread = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA';

  it('defaults to relevance', () => {
    expect(searchInput.parse({ query: 'ねこ' })).toEqual({ query: 'ねこ', sort: 'relevance' });
    expect(searchQuery.parse({ q: 'ねこ' })).toEqual({ q: 'ねこ', sort: 'relevance' });
  });

  it('takes every filter', () => {
    const value = { query: 'cat', board: 'news', mode: 'hybrid', sort: 'old', limit: 5, cursor: 's1_o_1', thread_id: thread, trip: 'AbCdEfGh_-' };
    expect(searchInput.parse(value)).toEqual(value);
    expect(searchQuery.parse({ q: 'cat', limit: '5', thread_id: thread, trip: 'AbCdEfGh_-', sort: 'new' })).toEqual({ q: 'cat', limit: 5, thread_id: thread, trip: 'AbCdEfGh_-', sort: 'new' });
  });

  it.each([
    { query: '' },
    { query: '  ' },
    { query: 'q'.repeat(201) },
    { query: 'q', mode: 'fuzzy' },
    { query: 'q', sort: 'score' },
    { query: 'q', limit: 101 },
    { query: 'q', thread_id: 'x' },
    { query: 'q', trip: 'x' },
    { query: 'q', cursor: '' },
  ])('rejects %j', (value) => {
    expect(passes(searchInput, value)).toBe(false);
  });

  it('accepts a 200-character query', () => expect(passes(searchInput, { query: 'q'.repeat(200) })).toBe(true));
});
