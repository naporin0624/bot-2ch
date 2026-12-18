import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HOT_PAGE, LATEST_PAGE, MENTIONS_PAGE, getMentionsInput, getMentionsQuery, hotThreadsInput, hotThreadsQuery, latestPostsInput, latestPostsQuery, latestSpendsSearch } from './social-params';

const TRIP = 'AbCdEfGhIj';

describe('page bounds', () => {
  it('pins the defaults and maxima', () => {
    expect([MENTIONS_PAGE, LATEST_PAGE, HOT_PAGE]).toEqual([
      { default: 50, max: 100 },
      { default: 50, max: 100 },
      { default: 20, max: 100 },
    ]);
  });
});

describe('get_mentions', () => {
  it.each([
    { name: 'trip only', input: { trip: TRIP }, ok: true },
    { name: 'all fields', input: { trip: TRIP, since: 'ms1_1', cursor: 'mc1_1_0_1', limit: 100 }, ok: true },
    { name: 'no trip', input: {}, ok: false },
    { name: 'a short trip', input: { trip: 'abc' }, ok: false },
    { name: 'limit 0', input: { trip: TRIP, limit: 0 }, ok: false },
    { name: 'limit 101', input: { trip: TRIP, limit: 101 }, ok: false },
    { name: 'a fractional limit', input: { trip: TRIP, limit: 1.5 }, ok: false },
    { name: 'an empty since', input: { trip: TRIP, since: '' }, ok: false },
    { name: 'an empty cursor', input: { trip: TRIP, cursor: '' }, ok: false },
    { name: 'a long cursor', input: { trip: TRIP, cursor: 'x'.repeat(513) }, ok: false },
  ])('MCP: $name', ({ input, ok }) => {
    expect(getMentionsInput.safeParse(input).success).toBe(ok);
  });

  it('REST coerces the limit from the query string', () => {
    expect(getMentionsQuery.parse({ trip: TRIP, limit: '7' })).toEqual({ trip: TRIP, limit: 7 });
    expect(getMentionsQuery.safeParse({ trip: TRIP, limit: '101' }).success).toBe(false);
  });
});

describe('latest_posts', () => {
  it.each([
    { name: 'nothing', input: {}, ok: true },
    { name: 'all fields', input: { query: 'abc', board: 'news', trip: 'AbCdEfGhIj', limit: 1, cursor: 'l1_1' }, ok: true },
    { name: 'a bad trip', input: { trip: 'AbC' }, ok: false },
    { name: 'a blank query', input: { query: '  ' }, ok: false },
    { name: 'a long query', input: { query: 'x'.repeat(201) }, ok: false },
    { name: 'a bad board', input: { board: 'A' }, ok: false },
    { name: 'limit 101', input: { limit: 101 }, ok: false },
  ])('MCP: $name', ({ input, ok }) => {
    expect(latestPostsInput.safeParse(input).success).toBe(ok);
  });

  it('REST coerces the limit', () => {
    expect(latestPostsQuery.parse({ limit: '3' })).toEqual({ limit: 3 });
  });
});

describe('hot_threads', () => {
  it('defaults the window to 24h', () => {
    expect(hotThreadsInput.parse({})).toEqual({ window: '24h', sort: 'momentum' });
    expect(hotThreadsQuery.parse({ limit: '5', window: '1h', sort: 'latest', cursor: 'h1_lh_1_1_a' })).toEqual({ window: '1h', sort: 'latest', limit: 5, cursor: 'h1_lh_1_1_a' });
  });

  it.each([
    { name: 'all fields', input: { window: '7d', sort: 'latest', query: 'abc', board: 'news', limit: 100, cursor: 'h1_lw_1_1_a' }, ok: true },
    { name: 'momentum', input: { sort: 'momentum' }, ok: true },
    { name: 'an unknown sort', input: { sort: 'new' }, ok: false },
    { name: 'an empty cursor', input: { cursor: '' }, ok: false },
    { name: 'a long cursor', input: { cursor: 'x'.repeat(513) }, ok: false },
    { name: 'an unknown window', input: { window: '2h' }, ok: false },
    { name: 'limit 101', input: { limit: 101 }, ok: false },
    { name: 'a blank query', input: { query: '' }, ok: false },
  ])('MCP: $name', ({ input, ok }) => {
    expect(hotThreadsInput.safeParse(input).success).toBe(ok);
  });
});

describe('the JSON Schema the tools advertise', () => {
  it.each([
    ['get_mentions', getMentionsInput],
    ['latest_posts', latestPostsInput],
    ['hot_threads', hotThreadsInput],
  ] as const)('%s', (name, schema) => {
    expect(z.toJSONSchema(schema)).toMatchSnapshot(name);
  });
});

describe('latestSpendsSearch', () => {
  it.each<[string, { readonly query?: string; readonly board?: string; readonly trip?: string }, boolean]>([
    ['nothing: posts_seq_idx, newest first', {}, false],
    ['a trip: posts_author_trip_idx', { trip: TRIP }, false],
    ['a trip and a board: the trip index', { trip: TRIP, board: 'news' }, false],
    ['a board alone: every post of the board is sorted', { board: 'news' }, true],
    ['a text query', { query: 'abc' }, true],
    ['a text query with a trip', { query: 'abc', trip: TRIP }, true],
  ])('%s', (_name, input, expected) => {
    expect(latestSpendsSearch(input)).toBe(expected);
  });
});
