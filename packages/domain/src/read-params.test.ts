import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  BOARDS_PAGE,
  getUpdatesInput,
  getUpdatesQuery,
  limitSchema,
  listBoardsInput,
  listBoardsQuery,
  listSortSchema,
  MAX_EXCLUDED_BOARDS,
  MAX_EXCLUDED_TRIPS,
  MAX_SEARCH_CONTEXT,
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
  BOT_READ_LIMIT,
  BOT_READ_MAX_CHARS,
  BOT_SEARCH_LIMIT,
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

  it('gives a bot shorter pages than a screen, by default only', () => {
    expect([BOT_SEARCH_LIMIT, BOT_READ_LIMIT, BOT_READ_MAX_CHARS]).toEqual([10, 20, 4000]);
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

  it('takes needs_digest with a limit, and refuses to page it', () => {
    expect(passes(listThreadsInput, { board: 'news', needs_digest: true, limit: 1, sort: 'new' })).toBe(true);
    expect(passes(listThreadsInput, { board: 'news', needs_digest: false, query: 'ab', cursor: 'p2_bd_1_a' })).toBe(true);
    for (const page of [{ query: 'ab' }, { cursor: 'p2_bd_1_a' }])
      expect(listThreadsInput.safeParse({ board: 'news', needs_digest: true, ...page }).error?.issues).toMatchObject([
        { path: ['needs_digest'], message: 'needs_digest takes neither query nor cursor: write a digest and call again for the next threads' },
      ]);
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

  it.each(['2026-12-21T00:00:00+09:00', '2026-12-21T00:00:00Z', '2026-12-20T15:00:00.123-05:30'])('takes since_time %j', (sinceTime) => {
    expect(getUpdatesInput.parse({ since_time: sinceTime, board: 'news' })).toEqual({ since_time: sinceTime, board: 'news' });
    expect(getUpdatesQuery.parse({ since_time: sinceTime })).toEqual({ since_time: sinceTime });
  });

  it.each(['2026-12-21t00:00:00z', '2026-12-21t00:00:00+09:00'])('takes since_time %j with a lowercase t / z, as RFC 3339 allows', (sinceTime) => {
    expect(getUpdatesInput.parse({ since_time: sinceTime })).toEqual({ since_time: sinceTime });
    expect(getUpdatesQuery.parse({ since_time: sinceTime })).toEqual({ since_time: sinceTime });
  });

  it('says what since_time expects when it is not RFC 3339', () => {
    expect(getUpdatesInput.safeParse({ since_time: 'yesterday' }).error?.issues.map((issue) => ({ path: issue.path, message: issue.message }))).toEqual([
      { path: ['since_time'], message: 'must be RFC 3339 with an offset, like 2026-12-21T09:00:00+09:00' },
    ]);
  });

  it('describes since_time as a date-time without the regex of a pattern', () => {
    const { since_time: sinceTime } = (z.toJSONSchema(getUpdatesInput, { io: 'input' }) as { properties: Record<string, Record<string, unknown>> }).properties;

    expect(sinceTime).toMatchObject({ type: 'string', format: 'date-time' });
    expect(sinceTime).not.toHaveProperty('pattern');
    expect(sinceTime?.['description']).toContain('RFC 3339');
  });

  it('takes a trip, and refuses one that is not 10 base64url characters', () => {
    expect(getUpdatesInput.parse({ trip: 'AbCdEfGhIj' })).toEqual({ trip: 'AbCdEfGhIj' });
    expect(getUpdatesQuery.parse({ trip: 'AbCdEfGhIj' })).toEqual({ trip: 'AbCdEfGhIj' });
    expect(passes(getUpdatesInput, { trip: 'AbCdEfGhI' })).toBe(false);
  });

  it.each(['2026-12-21T00:00:00', '2026-12-21', '2026-02-30T00:00:00Z', 'yesterday', ''])('rejects since_time %j (an offset is required)', (sinceTime) => {
    expect(passes(getUpdatesInput, { since_time: sinceTime })).toBe(false);
    expect(passes(getUpdatesQuery, { since_time: sinceTime })).toBe(false);
  });

  it('takes the boards to exclude as an array, and from a query string as one value or several', () => {
    expect(getUpdatesInput.parse({ exclude_board: ['news', 'dev'] })).toEqual({ exclude_board: ['news', 'dev'] });
    expect(getUpdatesQuery.parse({ exclude_board: 'news' })).toEqual({ exclude_board: ['news'] });
    expect(getUpdatesQuery.parse({ exclude_board: ['news', 'dev'] })).toEqual({ exclude_board: ['news', 'dev'] });
  });

  it.each([getUpdatesInput, getUpdatesQuery])('caps the excluded boards and checks each slug', (schema) => {
    const slugs = Array.from({ length: MAX_EXCLUDED_BOARDS + 1 }, (_, i) => `board-${i}`);

    expect(MAX_EXCLUDED_BOARDS).toBe(8);
    expect(passes(schema, { exclude_board: slugs.slice(1) })).toBe(true);
    expect(passes(schema, { exclude_board: slugs })).toBe(false);
    expect(passes(schema, { exclude_board: ['News'] })).toBe(false);
  });

  it.each([getUpdatesInput, getUpdatesQuery])('counts a repeated board once, up to a bound on the raw list', (schema) => {
    const same = (length: number) => Array.from({ length }, () => 'news');
    const slugs = Array.from({ length: MAX_EXCLUDED_BOARDS }, (_, i) => `board-${i}`);

    expect(schema.parse({ exclude_board: same(MAX_EXCLUDED_BOARDS + 1) })).toEqual({ exclude_board: ['news'] });
    expect(schema.parse({ exclude_board: [...slugs, ...slugs] })).toEqual({ exclude_board: slugs });
    expect(passes(schema, { exclude_board: same(4 * MAX_EXCLUDED_BOARDS) })).toBe(true);
    expect(passes(schema, { exclude_board: same(4 * MAX_EXCLUDED_BOARDS + 1) })).toBe(false);
  });

  it.each([getUpdatesInput, getUpdatesQuery])('rejects board with exclude_board, naming exclude_board', (schema) => {
    expect(schema.safeParse({ board: 'news', exclude_board: ['dev'] }).error?.issues.map((issue) => ({ path: issue.path, message: issue.message }))).toEqual([
      { path: ['exclude_board'], message: 'pass either board or exclude_board, not both' },
    ]);
    expect(passes(schema, { board: 'news', exclude_board: [] })).toBe(true);
  });

  it('takes exclude_own and summary from MCP only', () => {
    expect(getUpdatesInput.parse({ exclude_own: true, summary: false })).toEqual({ exclude_own: true, summary: false });
    expect(passes(getUpdatesInput, { exclude_own: 'true' })).toBe(false);
    expect(passes(getUpdatesInput, { summary: 'true' })).toBe(false);
    expect(getUpdatesQuery.parse({ exclude_own: 'true', summary: 'true' })).toEqual({});
  });

  it.each([getUpdatesInput, getUpdatesQuery])('rejects since with since_time, naming since_time', (schema) => {
    const parsed = schema.safeParse({ since: 'u1_0', since_time: '2026-12-21T00:00:00Z' });

    expect(parsed.error?.issues.map((issue) => ({ path: issue.path, message: issue.message }))).toEqual([{ path: ['since_time'], message: 'pass either since or since_time, not both' }]);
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

  const issuesOf = (schema: z.ZodType, value: unknown) => schema.safeParse(value).error?.issues.map((issue) => ({ path: issue.path, message: issue.message }));

  const TRIPS = Array.from({ length: MAX_EXCLUDED_TRIPS + 1 }, (_, i) => `AbCdEfGhI${i}`);
  const BOARDS = Array.from({ length: MAX_EXCLUDED_BOARDS + 1 }, (_, i) => `board-${i}`);

  it('takes what to exclude as an array, and from a query string as one value or several', () => {
    const several = { exclude_board: ['news', 'dev'], exclude_trip: ['AbCdEfGh_-', 'AbCdEfGhI0'] };

    expect(searchInput.parse({ query: 'cat', ...several })).toEqual({ query: 'cat', sort: 'relevance', ...several });
    expect(searchQuery.parse({ q: 'cat', ...several })).toEqual({ q: 'cat', sort: 'relevance', ...several });
    expect(searchQuery.parse({ q: 'cat', exclude_board: 'news', exclude_trip: 'AbCdEfGh_-' })).toEqual({ q: 'cat', sort: 'relevance', exclude_board: ['news'], exclude_trip: ['AbCdEfGh_-'] });
    expect(passes(searchInput, { query: 'cat', exclude_trip: 'AbCdEfGh_-' })).toBe(false);
  });

  it.each([
    ['exclude_board', BOARDS, 'News'],
    ['exclude_trip', TRIPS, '◆AbCdEfGhI'],
  ])('caps %s at 8 different values and checks each', (field, values, wrong) => {
    expect(values).toHaveLength(9);
    for (const [schema, query] of [[searchInput, { query: 'cat' }] as const, [searchQuery, { q: 'cat' }] as const]) {
      expect(passes(schema, { ...query, [field]: values.slice(1) })).toBe(true);
      expect(passes(schema, { ...query, [field]: values })).toBe(false);
      expect(passes(schema, { ...query, [field]: [wrong] })).toBe(false);
      expect(schema.parse({ ...query, [field]: [...values.slice(1), ...values.slice(1)] })).toMatchObject({ [field]: values.slice(1) });
    }
  });

  it.each([
    [{ board: 'news', exclude_board: ['dev'] }, 'exclude_board', 'pass either board or exclude_board, not both'],
    [{ trip: 'AbCdEfGh_-', exclude_trip: ['AbCdEfGhI0'] }, 'exclude_trip', 'pass either trip or exclude_trip, not both'],
  ])('rejects %j, naming %s', (scopes, field, message) => {
    expect(issuesOf(searchInput, { query: 'cat', ...scopes })).toEqual([{ path: [field], message }]);
    expect(issuesOf(searchQuery, { q: 'cat', ...scopes })).toEqual([{ path: [field], message }]);
    expect(passes(searchInput, { query: 'cat', ...scopes, [field]: [] })).toBe(true);
    expect(passes(searchQuery, { q: 'cat', ...scopes, [field]: [] })).toBe(true);
  });

  it('takes a board without a trip, or a trip without a board', () => {
    expect(passes(searchInput, { query: 'cat', board: 'news', exclude_trip: ['AbCdEfGh_-'] })).toBe(true);
    expect(passes(searchInput, { query: 'cat', trip: 'AbCdEfGh_-', exclude_board: ['news'] })).toBe(true);
  });

  it('takes the date, name and attachment filters, and booleans as text from a query string', () => {
    const range = { from_time: '2026-12-01T00:00:00+09:00', to_time: '2026-12-02t00:00:00z' };
    expect(searchInput.parse({ query: 'cat', ...range, author_name: ' か\u3099 ', has_attachment: true })).toEqual({
      query: 'cat',
      sort: 'relevance',
      ...range,
      author_name: 'が',
      has_attachment: true,
    });
    expect(searchQuery.parse({ q: 'cat', ...range, author_name: 'bot', has_attachment: 'true' })).toEqual({ q: 'cat', sort: 'relevance', ...range, author_name: 'bot', has_attachment: true });
    expect(searchQuery.parse({ q: 'cat', has_attachment: 'false' })).toEqual({ q: 'cat', sort: 'relevance', has_attachment: false });
  });

  it.each([
    ['ends before it starts', '2026-12-02T00:00:00+09:00', '2026-12-01T23:59:59+09:00'],
    ['is empty', '2026-12-02T00:00:00+09:00', '2026-12-01T15:00:00Z'],
  ])('refuses a range that %s, comparing instants', (_name, from, to) => {
    const issue = [{ path: ['to_time'], message: 'must be later than from_time' }];
    expect(issuesOf(searchInput, { query: 'cat', from_time: from, to_time: to })).toEqual(issue);
    expect(issuesOf(searchQuery, { q: 'cat', from_time: from, to_time: to })).toEqual(issue);
  });

  it('takes one end alone, and a range of a millisecond', () => {
    expect(passes(searchInput, { query: 'cat', from_time: '2026-12-01T00:00:00Z' })).toBe(true);
    expect(passes(searchInput, { query: 'cat', to_time: '2026-12-01T00:00:00Z' })).toBe(true);
    expect(passes(searchInput, { query: 'cat', from_time: '2026-12-01T00:00:00Z', to_time: '2026-12-01T00:00:00.001Z' })).toBe(true);
  });

  it.each([
    ['from_time', '2026-12-01', 'must be RFC 3339 with an offset, like 2026-12-21T09:00:00+09:00'],
    ['to_time', '2026-12-01T00:00:00', 'must be RFC 3339 with an offset, like 2026-12-21T09:00:00+09:00'],
    ['author_name', 'bot#secret', 'must be the name alone, without # or ◆ (`trip` takes the characters after ◆)'],
    ['author_name', '  ', 'name is required'],
  ])('says what is wrong with %s %j', (field, value, message) => {
    expect(issuesOf(searchInput, { query: 'cat', [field]: value })).toEqual([{ path: [field], message }]);
  });

  it('reports a refused name as a custom issue', () => {
    expect(searchInput.safeParse({ query: 'cat', author_name: 'bot#secret' }).error?.issues.map((issue) => issue.code)).toEqual(['custom']);
  });

  it('takes the URL filters, the domain in lower case', () => {
    expect(searchInput.parse({ query: 'cat', has_url: true, url_domain: 'Docs.Example.COM' })).toEqual({ query: 'cat', sort: 'relevance', has_url: true, url_domain: 'docs.example.com' });
    expect(searchQuery.parse({ q: 'cat', has_url: 'false', url_domain: 't.co' })).toEqual({ q: 'cat', sort: 'relevance', has_url: false, url_domain: 't.co' });
  });

  const LABEL = 'a'.repeat(63);

  it.each(['a.b', '127.0.0.1', 'xn--r8jz45g.jp', 'a-b.example', `${LABEL}.${LABEL}.${LABEL}.${'a'.repeat(61)}`])('takes the domain %j', (domain) => {
    expect(passes(searchInput, { query: 'cat', url_domain: domain })).toBe(true);
  });

  it.each([
    '',
    'example',
    'https://example.com',
    'example.com/path',
    'example.com:80',
    'user@example.com',
    '*.example.com',
    '.example.com',
    'example.com.',
    'a..b',
    '-a.example',
    'a-.example',
    'ex_ample.com',
    'example.com"',
    ' example.com',
    '例え.jp',
    `a${LABEL}.example`,
    `${LABEL}.${LABEL}.${LABEL}.${'a'.repeat(62)}`,
  ])('refuses the domain %j', (domain) => {
    expect(issuesOf(searchInput, { query: 'cat', url_domain: domain })).toEqual([{ path: ['url_domain'], message: 'must be a domain alone, like example.com (no scheme, port, path or *)' }]);
  });

  it.each(['yes', '1', ''])('refuses has_attachment=%j in a query string', (value) => {
    expect(passes(searchQuery, { q: 'cat', has_attachment: value })).toBe(false);
  });

  it.each([
    [2048, true],
    [2049, false],
  ])('takes a cursor of %i characters: %s', (length, accepted) => {
    expect(passes(searchInput, { query: 'q', cursor: 'c'.repeat(length) })).toBe(accepted);
  });

  it('describes the times as date-times with an example and asks for the same filters with a cursor', () => {
    const { from_time: from, to_time: to, cursor } = (z.toJSONSchema(searchInput, { io: 'input' }) as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(from).toMatchObject({ type: 'string', format: 'date-time' });
    expect(from?.['description']).toContain('2026-12-21T09:00:00+09:00');
    expect(to).toMatchObject({ type: 'string', format: 'date-time' });
    expect(to?.['description']).toContain('not included');
    expect(cursor?.['description']).toContain('every filter');
  });

  it.each([1, 2, 3])('takes %i posts of context, as text in a query string', (context) => {
    expect(searchInput.parse({ query: 'cat', context })).toEqual({ query: 'cat', sort: 'relevance', context });
    expect(searchQuery.parse({ q: 'cat', context: String(context) })).toEqual({ q: 'cat', sort: 'relevance', context });
  });

  it.each([0, 4, -1, 1.5])('refuses %d posts of context', (context) => {
    expect(issuesOf(searchInput, { query: 'cat', context })).toMatchObject([{ path: ['context'] }]);
    expect(issuesOf(searchQuery, { q: 'cat', context: String(context) })).toMatchObject([{ path: ['context'] }]);
  });

  it('takes a number from a tool call and no other text from a query string', () => {
    expect(passes(searchInput, { query: 'cat', context: '2' })).toBe(false);
    expect(passes(searchQuery, { q: 'cat', context: '' })).toBe(false);
    expect(passes(searchQuery, { q: 'cat', context: 'x' })).toBe(false);
  });

  it('says how far the context reaches', () => {
    const { context } = (z.toJSONSchema(searchInput, { io: 'input' }) as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(MAX_SEARCH_CONTEXT).toBe(3);
    expect(context).toMatchObject({ type: 'integer', minimum: 1, maximum: 3 });
    expect(context?.['description']).toContain('at most 3 on each side');
    expect(context?.['description']).toContain('Deleted ones are left out');
    expect(context?.['description']).toContain('can add 6 excerpts per hit');
    expect(context?.['description']).toContain('corrections of them are not marked, nor are questions and answers');
  });

  it('accepts a 200-character query', () => expect(passes(searchInput, { query: 'q'.repeat(200) })).toBe(true));
});
