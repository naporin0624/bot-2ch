import { BoardNotFoundError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { SearchRepository } from '../../repositories/ports';
import { fakeBoards, NOW, SLUG } from '../write.fixture';
import { MAX_QUERY_CHARS } from '@bot-2ch/domain/schemas';
import { encodeSearchCursor } from '@bot-2ch/domain/cursor';
import type { PostNo, SearchCursor, ThreadID, Trip } from '@bot-2ch/domain/model';
import { RELEVANCE_WINDOW, SEARCH_PAGE } from '@bot-2ch/domain/read-params';
import type { FoundRows, Neighbour, SearchRow } from '../../repositories/ports';
import { createSearchService } from './index';
import {
  checkQuery,
  SHORT_QUERY_PAGED_POSTS,
  SHORT_QUERY_SCAN_LIMIT,
  SHORT_QUERY_SCAN_POSTS,
  SHORT_QUERY_WINDOW_MS,
  postTextMatchOf,
  RANKED_POSTS,
  textMatchOf,
  toLikePattern,
  URL_CHECK_LIMIT,
  URL_CHECK_POSTS,
  WALKED_POSTS,
} from './keyword';

const found = (rows: readonly SearchRow[], unchecked: FoundRows['unchecked'] = null, stopped: FoundRows['stopped'] = null): FoundRows => ({ rows, unchecked, stopped });

const setup = () => {
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync({ slug, title: '', description: '', createdAt: 0, lastPostedAt: 0 }) : errAsync(new BoardNotFoundError(slug))));
  const search = {
    fullText: vi.fn<SearchRepository['fullText']>(() => okAsync(found([]))),
    substring: vi.fn<SearchRepository['substring']>(() => okAsync(found([]))),
    scanStart: vi.fn<SearchRepository['scanStart']>(() => okAsync(null)),
    recentStart: vi.fn<SearchRepository['recentStart']>(() => okAsync(null)),
    oldest: vi.fn<SearchRepository['oldest']>(() => okAsync(0)),
    fullTextStart: vi.fn<SearchRepository['fullTextStart']>(() => okAsync(null)),
    substringStart: vi.fn<SearchRepository['substringStart']>(() => okAsync(null)),
    candidates: vi.fn<SearchRepository['candidates']>(() => okAsync([])),
    hitTexts: vi.fn<SearchRepository['hitTexts']>(() => okAsync([])),
    neighbours: vi.fn<SearchRepository['neighbours']>(() => okAsync([])),
  };
  return { search, service: createSearchService({ boards, search, index: undefined, now: () => NOW }) };
};

describe('checkQuery', () => {
  it.each([
    ['  雑談  ', ok('雑談')],
    ['', err(new ValidationError([{ path: 'query', message: 'query is empty' }]))],
    ['   ', err(new ValidationError([{ path: 'query', message: 'query is empty' }]))],
    ['😀'.repeat(MAX_QUERY_CHARS), ok('😀'.repeat(MAX_QUERY_CHARS))],
    ['a'.repeat(MAX_QUERY_CHARS + 1), err(new ValidationError([{ path: 'query', message: 'query is longer than 200 characters' }]))],
  ])('%j', (raw, result) => {
    expect(checkQuery(raw)).toEqual(result);
  });
});

describe('toLikePattern', () => {
  it('escapes LIKE wildcards and the escape character', () => {
    expect(toLikePattern('5%_\\x')).toBe('%5\\%\\_\\\\x%');
  });
});

const row = (seq: number, score = 0): SearchRow => ({ seq, threadID: 'T' as ThreadID, board: SLUG, no: 1 as SearchRow['no'], title: 't', excerpt: `e${seq}`, score, ceiling: 30, correctedBy: [] });
const hitOf = ({ seq: _seq, ceiling: _ceiling, ...hit }: SearchRow) => hit;
const relevance = { sort: 'relevance' } as const;

describe('textMatchOf', () => {
  it.each([
    ['abc', { kind: 'fullText', needle: 'abc' }],
    ['😀😀😀', { kind: 'fullText', needle: '😀😀😀' }],
    ['😀x', { kind: 'substring', pattern: '%😀x%' }],
    ['a', { kind: 'substring', pattern: '%a%' }],
  ])('%j', (query, match) => {
    expect(textMatchOf(query)).toEqual(match);
  });
});

describe('postTextMatchOf', () => {
  it.each([
    ['abc', { kind: 'fullText', words: ['abc'] }],
    ['b abc\u30005%', { kind: 'fullText', words: ['b', 'abc', '5%'] }],
    ['"b abc" d', { kind: 'fullText', words: ['b abc', 'd'] }],
    ['b\u30005%', { kind: 'substring', words: ['b', '5%'], patterns: ['%b%', '%5\\%%'] }],
    ['"b c"', { kind: 'fullText', words: ['b c'] }],
    ['""', { kind: 'substring', words: ['""'], patterns: ['%""%'] }],
    ['"abc', { kind: 'fullText', words: ['"abc'] }],
  ])('%j', (query, match) => {
    expect(postTextMatchOf(query)).toEqual(match);
  });
});

describe('search.search', () => {
  it('uses the trigram index from 3 characters, across boards, one page by default', async () => {
    const { service, search } = setup();
    search.fullText.mockReturnValue(okAsync(found([row(4, 9)])));

    expect(await service.search({ query: ' 雑談ス ', ...relevance })).toEqual(ok({ hits: [hitOf(row(4, 9))], nextCursor: null }));
    expect(search.fullText).toHaveBeenCalledWith(
      { words: ['雑談ス'] },
      {},
      { sort: 'relevance', limit: SEARCH_PAGE.default + 1, window: RELEVANCE_WINDOW, checked: URL_CHECK_LIMIT, walked: RANKED_POSTS },
    );
    expect(search.substring).not.toHaveBeenCalled();
  });

  it('looks for each word of a query, short ones too, when the index knows one of them', async () => {
    const { service, search } = setup();

    await service.search({ query: 'v2 デプロイ', ...relevance });

    expect(search.fullText.mock.lastCall?.[0]).toEqual({ words: ['v2', 'デプロイ'] });
    expect(search.recentStart).not.toHaveBeenCalled();
  });

  it('keeps the bounds of a short query when every word is short', async () => {
    const { service, search } = setup();
    search.recentStart.mockReturnValue(okAsync(NOW - 9));

    expect(await service.search({ query: '猫 v2', sort: 'new' })).toEqual(ok({ hits: [], nextCursor: null, searchedFrom: NOW - 9 }));
    expect(search.substring.mock.lastCall?.[0]).toEqual({ words: ['猫', 'v2'], patterns: ['%猫%', '%v2%'], since: NOW - 9, newest: SHORT_QUERY_SCAN_LIMIT });
    expect(search.fullText).not.toHaveBeenCalled();
  });

  it('falls back to LIKE on recent excerpts below 3 characters, scoped by board', async () => {
    const { service, search } = setup();

    await service.search({ query: '😀x', board: SLUG, sort: 'new' });

    expect(search.substring).toHaveBeenCalledWith(
      { patterns: ['%😀x%'], words: ['😀x'], since: NOW - SHORT_QUERY_WINDOW_MS, newest: SHORT_QUERY_SCAN_LIMIT },
      { board: SLUG },
      { sort: 'new', limit: SEARCH_PAGE.default + 1, window: RELEVANCE_WINDOW, checked: URL_CHECK_LIMIT },
    );
    expect(search.fullText).not.toHaveBeenCalled();
    expect(search.scanStart).not.toHaveBeenCalled();
  });

  it('passes the filters, the limit and the decoded cursor', async () => {
    const { service, search } = setup();
    const filter = {
      board: SLUG,
      threadID: 'T' as ThreadID,
      trip: 'AbCdEfGh_-' as Trip,
      excludeBoards: ['news' as BoardSlug],
      excludeTrips: ['AbCdEfGhI0' as Trip],
      authorName: 'bot',
      from: 5,
      to: 9,
      hasAttachment: true,
    };

    await service.search({ query: 'abc', ...filter, sort: 'old', limit: 2, cursor: encodeSearchCursor('old', { score: 0, seq: 7, ceiling: 0 }) });

    expect(search.fullText).toHaveBeenCalledWith({ words: ['abc'] }, filter, {
      sort: 'old',
      after: { kind: 'seq', seq: 7 },
      limit: 3,
      window: RELEVANCE_WINDOW,
      checked: URL_CHECK_LIMIT,
      walked: WALKED_POSTS,
    });
    expect(search.scanStart).not.toHaveBeenCalled();
  });

  it.each([
    ['relevance', encodeSearchCursor('relevance', { score: 5, seq: 2, ceiling: 30 })],
    ['new', encodeSearchCursor('new', { score: 5, seq: 2, ceiling: 30 })],
    ['old', encodeSearchCursor('old', { score: 5, seq: 2, ceiling: 30 })],
  ] as const)('gives a %s cursor at the last hit of a full page', async (sort, cursor) => {
    const { service, search } = setup();
    search.fullText.mockReturnValue(okAsync(found([row(4, 20), row(1, 9), row(2, 5), row(3, 1)])));

    expect(await service.search({ query: 'abc', sort, limit: 3 })).toEqual(ok({ hits: [hitOf(row(4, 20)), hitOf(row(1, 9)), hitOf(row(2, 5))], nextCursor: cursor }));
  });

  it.each([
    [2, [row(1), row(2)]],
    [0, [row(1)]],
  ])('gives no cursor when nothing follows a page of %i', async (limit, rows) => {
    const { service, search } = setup();
    search.fullText.mockReturnValue(okAsync(found(rows)));

    expect((await service.search({ query: 'abc', sort: 'new', limit })).map((page) => page.nextCursor)).toEqual(ok(null));
  });

  describe('context', () => {
    const near = (no: number): Neighbour => ({ no: no as PostNo, author: { name: 'a', trip: null }, excerpt: `n${no}`, createdAt: no });
    const rows = [row(4, 20), row(1, 9), row(2, 5)];

    it.each([
      ['abc', 'fullText'],
      ['猫', 'substring'],
    ] as const)('gives each hit of %s the posts read for its place, and leaves the page as it was', async (query, method) => {
      const { service, search } = setup();
      search[method].mockReturnValue(okAsync(found(rows)));
      search.neighbours.mockReturnValue(
        okAsync([
          { hit: 1, post: near(7) },
          { hit: 1, post: near(9) },
        ]),
      );
      const input = { query, sort: 'new', limit: 2 } as const;

      const plain = (await service.search(input))._unsafeUnwrap();
      expect(search.neighbours).not.toHaveBeenCalled();
      expect(plain.hits[0]).not.toHaveProperty('context');

      expect(await service.search({ ...input, context: 3 })).toEqual(
        ok({
          ...plain,
          hits: [
            { ...hitOf(row(4, 20)), context: [] },
            { ...hitOf(row(1, 9)), context: [near(7), near(9)] },
          ],
        }),
      );
      expect(search.neighbours).toHaveBeenCalledExactlyOnceWith([hitOf(row(4, 20)), hitOf(row(1, 9))], 3);
    });

    it('reads nothing for a page without hits', async () => {
      const { service, search } = setup();

      expect(await service.search({ query: 'abc', ...relevance, context: 1 })).toEqual(ok({ hits: [], nextCursor: null }));
      expect(search.neighbours).not.toHaveBeenCalled();
    });

    it('fails when the posts around the hits cannot be read', async () => {
      const { service, search } = setup();
      const down = new StorageUnavailableError();
      search.fullText.mockReturnValue(okAsync(found(rows)));
      search.neighbours.mockReturnValue(errAsync(down));

      expect(await service.search({ query: 'abc', ...relevance, context: 1 })).toEqual(err(down));
    });
  });

  it('refuses an unknown board, a bad query and a cursor of another sort before searching', async () => {
    const { service, search } = setup();

    expect(await service.search({ query: 'abc', board: 'nope' as BoardSlug, ...relevance })).toEqual(err(new BoardNotFoundError('nope' as BoardSlug)));
    expect((await service.search({ query: ' ', ...relevance }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(await service.search({ query: 'abc', sort: 'new', cursor: encodeSearchCursor('old', { score: 0, seq: 1, ceiling: 1 }) })).toEqual(
      err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }])),
    );
    expect(await service.search({ query: 'abc', ...relevance, cursor: 'x' as SearchCursor })).toEqual(err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }])));
    expect(search.fullText).not.toHaveBeenCalled();
  });

  it('searches a short query in 30 days or the date range, and at most 5,000 posts of it', () => {
    expect(SHORT_QUERY_WINDOW_MS).toBe(2_592_000_000);
    expect(SHORT_QUERY_SCAN_POSTS).toBe(5000);
    expect(SHORT_QUERY_PAGED_POSTS).toBe(5900);
    expect(SHORT_QUERY_SCAN_LIMIT).toBe(6000);
    expect(URL_CHECK_POSTS).toBe(1000);
  });

  const LONG_AGO = NOW - 3 * SHORT_QUERY_WINDOW_MS;

  it.each([
    ['both ends', { from: LONG_AGO, to: LONG_AGO + 9 }, LONG_AGO],
    ['only a start', { from: LONG_AGO }, LONG_AGO],
    ['only an end', { to: LONG_AGO }, 0],
  ])('looks for a short query in the asked range, however old, with %s', async (_name, range, since) => {
    const { service, search } = setup();
    search.substring.mockReturnValue(okAsync(found([row(4)])));

    expect(await service.search({ query: '猫', ...range, sort: 'new' })).toEqual(ok({ hits: [hitOf(row(4))], nextCursor: null }));
    expect(search.scanStart).toHaveBeenCalledExactlyOnceWith(range, SHORT_QUERY_SCAN_POSTS);
    expect(search.substringStart).not.toHaveBeenCalled();
    expect(search.substring).toHaveBeenCalledWith({ patterns: ['%猫%'], words: ['猫'], since }, range, {
      sort: 'new',
      limit: SEARCH_PAGE.default + 1,
      window: RELEVANCE_WINDOW,
      checked: URL_CHECK_LIMIT,
    });
  });

  const MONTH_AGO = NOW - SHORT_QUERY_WINDOW_MS;

  it.each([
    ['the board holds fewer posts', null, MONTH_AGO],
    ['30 days hold fewer posts', MONTH_AGO - 1, MONTH_AGO],
    ['30 days hold more posts', MONTH_AGO + 7, MONTH_AGO + 7],
  ])('looks for a short query without dates among the newest posts of 30 days, and says from when, if %s', async (_name, recent, since) => {
    const { service, search } = setup();
    search.recentStart.mockReturnValue(okAsync(recent));

    expect(await service.search({ query: '猫', ...relevance })).toEqual(ok({ hits: [], nextCursor: null, searchedFrom: since }));
    expect(search.recentStart).toHaveBeenCalledExactlyOnceWith(SHORT_QUERY_SCAN_POSTS);
    expect(search.scanStart).not.toHaveBeenCalled();
    expect(search.substring.mock.lastCall?.[0]).toEqual({ patterns: ['%猫%'], words: ['猫'], since, newest: SHORT_QUERY_SCAN_LIMIT });
  });

  it.each([
    ['a board without a post', null],
    ['a board of exactly 30 days', MONTH_AGO],
    ['a younger board', MONTH_AGO + 1],
  ])('looks at every post of %s for a short query, and says nothing', async (_name, oldest) => {
    const { service, search } = setup();
    search.oldest.mockReturnValue(okAsync(oldest));
    search.substring.mockReturnValue(okAsync(found([row(4), row(3)])));
    const input = { query: '猫', sort: 'new', limit: 1 } as const;

    const first = (await service.search(input))._unsafeUnwrap();
    const second = (await service.search({ ...input, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([first.searchedFrom, second.searchedFrom]).toEqual([undefined, undefined]);
    expect(search.substring.mock.calls.map(([match]) => match.since)).toEqual([0, 0]);
  });

  it('says from when a young board was searched when it holds more posts than a call reads', async () => {
    const { service, search } = setup();
    search.oldest.mockReturnValue(okAsync(MONTH_AGO + 1));
    search.recentStart.mockReturnValue(okAsync(MONTH_AGO + 7));

    expect((await service.search({ query: '猫', ...relevance }))._unsafeUnwrap().searchedFrom).toBe(MONTH_AGO + 7);
  });

  it('keeps the start of the first page of a short query without dates, until a page would read too many posts', async () => {
    const { service, search } = setup();
    search.recentStart
      .mockReturnValueOnce(okAsync(MONTH_AGO + 7))
      .mockReturnValueOnce(okAsync(MONTH_AGO + 6))
      .mockReturnValue(okAsync(MONTH_AGO + 500));
    search.substring.mockReturnValue(okAsync(found([row(4), row(3)])));
    const input = { query: '猫', sort: 'new', limit: 1 } as const;

    const first = (await service.search(input))._unsafeUnwrap();
    const second = (await service.search({ ...input, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();

    const third = (await service.search({ ...input, cursor: second.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([first.searchedFrom, second.searchedFrom, third.searchedFrom]).toEqual([MONTH_AGO + 7, MONTH_AGO + 7, MONTH_AGO + 500]);
    expect(search.recentStart.mock.calls).toEqual([[SHORT_QUERY_SCAN_POSTS], [SHORT_QUERY_PAGED_POSTS], [SHORT_QUERY_PAGED_POSTS]]);
    expect(search.substring.mock.lastCall?.[0]).toMatchObject({ since: MONTH_AGO + 500, newest: SHORT_QUERY_SCAN_LIMIT });
  });

  it.each([
    ['the range holds few posts', LONG_AGO + 7, null, LONG_AGO + 7],
    ['the limit lies before the cursor', LONG_AGO + 7, LONG_AGO + 6, LONG_AGO + 7],
    ['the limit lies after the cursor', LONG_AGO + 7, LONG_AGO + 8, LONG_AGO + 8],
    ['the cursor lies before the range', LONG_AGO - 1, null, LONG_AGO],
  ])('starts a later page of a dated short query no further back than its limit when %s', async (_name, start, limit, since) => {
    const { service, search } = setup();
    search.scanStart.mockReturnValue(okAsync(limit));
    const range = { from: LONG_AGO, to: NOW };

    await service.search({ query: '猫', sort: 'new', ...range, cursor: encodeSearchCursor('new', { score: 0, seq: 5, ceiling: 0, start }) });
    expect(search.scanStart).toHaveBeenCalledExactlyOnceWith(range, SHORT_QUERY_PAGED_POSTS);
    expect(search.recentStart).not.toHaveBeenCalled();
    expect(search.substring.mock.lastCall?.[0]).toEqual({ patterns: ['%猫%'], words: ['猫'], since });
  });

  it.each([{ threadID: 'T' as ThreadID }, { threadID: 'T' as ThreadID, to: NOW }])(
    'goes on from the start in the cursor for a short query with %j, without looking a start up again',
    async (filter) => {
      const { service, search } = setup();

      await service.search({ query: '猫', sort: 'new', ...filter, cursor: encodeSearchCursor('new', { score: 0, seq: 5, ceiling: 0, start: 7 }) });
      expect([search.recentStart.mock.calls, search.scanStart.mock.calls]).toEqual([[], []]);
      expect(search.substring.mock.lastCall?.[0]).toEqual({ patterns: ['%猫%'], words: ['猫'], since: 7 });
    },
  );

  it.each([
    ['up to 30 days back', MONTH_AGO - 1, { since: MONTH_AGO, answer: { searchedFrom: MONTH_AGO } }],
    ['whole, and says nothing, when no post is older', MONTH_AGO, { since: 0, answer: {} }],
  ])('reads one thread for a short query without dates %s', async (_name, oldest, { since, answer }) => {
    const { service, search } = setup();
    search.oldest.mockReturnValue(okAsync(oldest));

    expect(await service.search({ query: '猫', threadID: 'T' as ThreadID, ...relevance })).toEqual(ok({ hits: [], nextCursor: null, ...answer }));
    expect(search.recentStart).not.toHaveBeenCalled();
    expect(search.substring.mock.lastCall?.[0]).toEqual({ patterns: ['%猫%'], words: ['猫'], since });
  });

  it('says where a short query started when the range holds more posts than it reads, even without a hit', async () => {
    const { service, search } = setup();
    search.scanStart.mockReturnValue(okAsync(LONG_AGO + 5));

    expect(await service.search({ query: '猫', from: LONG_AGO, ...relevance })).toEqual(ok({ hits: [], nextCursor: null, searchedFrom: LONG_AGO + 5 }));
    expect(search.substring.mock.lastCall?.[0]).toMatchObject({ since: LONG_AGO + 5 });
  });

  it.each([
    [{ from: LONG_AGO }, LONG_AGO],
    [{ to: LONG_AGO }, 0],
  ])('reads the whole range %j of one thread, which holds at most 1000 posts', async (range, since) => {
    const { service, search } = setup();

    expect(await service.search({ query: '猫', threadID: 'T' as ThreadID, ...range, ...relevance })).toEqual(ok({ hits: [], nextCursor: null }));
    expect(search.scanStart).not.toHaveBeenCalled();
    expect(search.substring.mock.lastCall?.[0]).toMatchObject({ since });
  });

  it('leaves searchedFrom out when the reading starts where the range does', async () => {
    const { service, search } = setup();
    search.scanStart.mockReturnValue(okAsync(LONG_AGO));

    expect(await service.search({ query: '猫', from: LONG_AGO, ...relevance })).toEqual(ok({ hits: [], nextCursor: null }));
  });

  it.each(['relevance', 'new', 'old'] as const)('keeps the start of the first page on every page of a short %s search', async (sort) => {
    const { service, search } = setup();
    search.scanStart.mockReturnValueOnce(okAsync(LONG_AGO + 5)).mockReturnValue(okAsync(LONG_AGO + 4));
    search.substring.mockReturnValue(okAsync(found([row(4), row(3)])));
    const input = { query: '猫', from: LONG_AGO, sort, limit: 1 };

    const first = (await service.search(input))._unsafeUnwrap();
    const second = (await service.search({ ...input, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([first.searchedFrom, second.searchedFrom]).toEqual([LONG_AGO + 5, LONG_AGO + 5]);
    expect(search.substring.mock.calls.map(([match]) => match.since)).toEqual([LONG_AGO + 5, LONG_AGO + 5]);
    expect(search.scanStart.mock.calls.map(([, posts]) => posts)).toEqual([SHORT_QUERY_SCAN_POSTS, SHORT_QUERY_PAGED_POSTS]);
  });

  it('keeps a whole range whole on the next page, and the 30 days of a search without dates where they were, and says so of the latter alone', async () => {
    const { service, search } = setup();
    search.substring.mockReturnValue(okAsync(found([row(4), row(3)])));
    const dated = { query: '猫', from: LONG_AGO, sort: 'new', limit: 1 } as const;

    const first = (await service.search(dated))._unsafeUnwrap();
    expect((await service.search({ ...dated, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap()).not.toHaveProperty('searchedFrom');

    const start = NOW - SHORT_QUERY_WINDOW_MS - 60_000;
    const cursor = encodeSearchCursor('new', { score: 0, seq: 5, ceiling: 0, start });
    expect((await service.search({ query: '猫', sort: 'new', cursor }))._unsafeUnwrap().searchedFrom).toBe(start);
    expect(search.substring.mock.lastCall?.[0]).toMatchObject({ since: start });
  });

  it('counts a range that starts before 1970 from 1970, so that its cursor can be read back', async () => {
    const { service, search } = setup();
    search.substring.mockReturnValue(okAsync(found([row(4), row(3)])));

    const page = (await service.search({ query: '猫', from: -5, sort: 'new', limit: 1 }))._unsafeUnwrap();

    expect(page.nextCursor).toBe(encodeSearchCursor('new', { score: 0, seq: 4, ceiling: 0, start: 0 }));
  });

  describe('when the walk over the index stopped', () => {
    const answer = async (
      sort: 'new' | 'old',
      stopped: FoundRows['stopped'],
      input: { readonly from?: number; readonly to?: number } = {},
      rows: readonly SearchRow[] = [],
      unchecked: FoundRows['unchecked'] = null,
    ) => {
      const { service, search } = setup();
      search.fullText.mockReturnValue(okAsync(found(rows, unchecked, stopped)));
      return (await service.search({ query: 'abc', sort, limit: 1, ...input }))._unsafeUnwrap();
    };

    it.each([
      ['new', { nextCursor: 's1_n_a', searchedFrom: 91 }],
      ['old', { nextCursor: 's1_o_8', searchedTo: 90 }],
    ] as const)('goes on by %s with the first post left, and says how far it looked', async (sort, said) => {
      expect(await answer(sort, { seq: 9, createdAt: 90 })).toEqual({ hits: [], ...said });
    });

    it.each(['new', 'old'] as const)('goes on by %s from the last hit when one more was found', async (sort) => {
      const page = await answer(sort, { seq: 9, createdAt: 90 }, {}, [row(12), row(11)]);

      expect(page.nextCursor).toBe(encodeSearchCursor(sort, { score: 0, seq: 12, ceiling: 0 }));
    });

    it.each([
      ['new', { from: 90 }, true],
      ['new', { from: 91 }, false],
      ['new', { to: 5 }, true],
      ['old', { to: 91 }, true],
      ['old', { to: 90 }, false],
      ['old', { from: 200 }, true],
    ] as const)('by %s in the range %j has posts left: %s', async (sort, range, isLeft) => {
      expect((await answer(sort, { seq: 9, createdAt: 90 }, range)).nextCursor !== null).toBe(isLeft);
    });

    it('goes on with an unchecked URL before the stop', async () => {
      expect(await answer('new', { seq: 9, createdAt: 90 }, {}, [], { seq: 15, createdAt: 150 })).toEqual({ hits: [], nextCursor: 's1_n_g' });
    });

    it.each([
      [90, true],
      [91, false],
    ])('has no posts left before the start %i of a URL filter: %s', async (start, isLeft) => {
      const { service, search } = setup();
      search.fullTextStart.mockReturnValue(okAsync(start));
      search.fullText.mockReturnValue(okAsync(found([], null, { seq: 9, createdAt: 90 })));

      const page = (await service.search({ query: 'abc', url: { kind: 'any' }, sort: 'new' }))._unsafeUnwrap();
      expect(page.nextCursor !== null).toBe(isLeft);
    });

    it('ranks the newest 5000 by relevance, and keeps from when in the cursor', async () => {
      const { service, search } = setup();
      search.fullText.mockReturnValue(okAsync(found([row(12, 5), row(11, 4)], null, { seq: 9, createdAt: 90 })));

      const page = (await service.search({ query: 'abc', limit: 1, ...relevance }))._unsafeUnwrap();

      expect(search.fullText.mock.lastCall?.[2]).toMatchObject({ walked: RANKED_POSTS });
      expect(RANKED_POSTS).toBe(5000);
      expect(page).toMatchObject({ nextCursor: encodeSearchCursor('relevance', { score: 5, seq: 12, ceiling: row(12, 5).ceiling, stopped: { seq: 9, createdAt: 90 } }), searchedFrom: 91 });
      expect(page).not.toHaveProperty('searchedTo');
    });

    it.each([
      [undefined, 91],
      [100, 100],
    ])('reads the later pages of a ranking from there, or from the later start %s asked for', async (from, expected) => {
      const { service, search } = setup();
      const cursor = encodeSearchCursor('relevance', { score: 5, seq: 9, ceiling: 12, start: 91 });

      const page = await service.search({ query: 'abc', ...relevance, cursor, from });

      expect(search.fullText.mock.lastCall?.[1]).toEqual({ from: expected });
      expect(page).toEqual(ok({ hits: [], nextCursor: null, ...(from === undefined ? { searchedFrom: 91 } : {}) }));
    });

    it('says on a later page from when the first one looked', async () => {
      const { service, search } = setup();
      const cursor = encodeSearchCursor('relevance', { score: 5, seq: 9, ceiling: 12, stopped: { seq: 9, createdAt: 90 } });

      expect(await service.search({ query: 'abc', ...relevance, cursor })).toEqual(ok({ hits: [], nextCursor: null, searchedFrom: 91 }));
      expect(search.fullText.mock.lastCall?.[1]).toEqual({});
      expect(search.fullText.mock.lastCall?.[2].after).toMatchObject({ stopped: { seq: 9, createdAt: 90 } });
    });

    it('ends a ranking that has no more hits, and says from when it looked', async () => {
      const { service, search } = setup();
      search.fullText.mockReturnValue(okAsync(found([row(12)], null, { seq: 9, createdAt: 90 })));

      expect(await service.search({ query: 'abc', ...relevance })).toEqual(ok({ hits: [hitOf(row(12))], nextCursor: null, searchedFrom: 91 }));
    });

    it.each([
      [{ seq: 15, createdAt: 150 }, 151],
      [{ seq: 15, createdAt: 80 }, 91],
    ])('says the later of the two when a URL was left unchecked too: %j', async (unchecked, searchedFrom) => {
      const { service, search } = setup();
      search.fullText.mockReturnValue(okAsync(found([], unchecked, { seq: 9, createdAt: 90 })));

      expect((await service.search({ query: 'abc', url: { kind: 'any' }, ...relevance }))._unsafeUnwrap().searchedFrom).toBe(searchedFrom);
    });
  });

  describe('with a URL filter', () => {
    const url = { kind: 'domain', domain: 'example.com' } as const;

    it('checks the URLs of a bounded number of posts, and says from when', async () => {
      const { service, search } = setup();
      search.fullTextStart.mockReturnValue(okAsync(70));
      search.fullText.mockReturnValue(okAsync(found([row(4), row(3)])));

      const page = (await service.search({ query: 'abc', board: SLUG, url, sort: 'new', limit: 1 }))._unsafeUnwrap();

      expect(page).toEqual({ hits: [hitOf(row(4))], nextCursor: encodeSearchCursor('new', { score: 0, seq: 4, ceiling: 0, start: 70 }), searchedFrom: 70 });
      expect(search.fullTextStart).toHaveBeenCalledExactlyOnceWith({ words: ['abc'] }, { board: SLUG, url, from: 0 }, URL_CHECK_POSTS, WALKED_POSTS);
      expect(search.fullText.mock.lastCall?.[1]).toEqual({ board: SLUG, url, from: 70 });

      await service.search({ query: 'abc', board: SLUG, url, sort: 'new', limit: 1, cursor: page.nextCursor ?? undefined });

      expect(search.fullTextStart).toHaveBeenCalledOnce();
      expect(search.fullText.mock.lastCall?.[1]).toEqual({ board: SLUG, url, from: 70 });
    });

    it('checks every candidate when there are no more than that', async () => {
      const { service, search } = setup();

      expect(await service.search({ query: 'abc', url, from: 5, ...relevance })).toEqual(ok({ hits: [], nextCursor: null }));
      expect(search.fullText.mock.lastCall?.[1]).toEqual({ url, from: 5 });
    });

    it('ranks every match among the posts it checked', async () => {
      const { service, search } = setup();

      await service.search({ query: 'abc', url, ...relevance });
      await service.search({ query: '猫', url, ...relevance });

      // No more than URL_CHECK_POSTS pass, so all of them are checked and none is looked for past them.
      expect(search.fullText.mock.lastCall?.[2]).toMatchObject({ window: URL_CHECK_LIMIT, checked: RANKED_POSTS });
      search.fullTextStart.mockReturnValue(okAsync(7));
      await service.search({ query: 'abc', url, ...relevance });
      expect(search.fullText.mock.lastCall?.[2]).toMatchObject({ window: URL_CHECK_LIMIT, checked: URL_CHECK_LIMIT });
      expect(search.substring.mock.lastCall?.[2]).toMatchObject({ window: URL_CHECK_LIMIT, checked: URL_CHECK_LIMIT });
      expect(URL_CHECK_LIMIT).toBeGreaterThan(URL_CHECK_POSTS);
    });

    it.each(
      (['abc', '猫'] as const).flatMap((query) => [
        { query, sort: 'new' as const, next: 's1_n_a~1' },
        { query, sort: 'old' as const, next: 's1_o_8~1' },
      ]),
    )('goes on from the first post left unchecked when a $sort page for $query is not full', async ({ query, sort, next }) => {
      const { service, search } = setup();
      const cursor = encodeSearchCursor(sort, { score: 0, seq: 20, ceiling: 0, start: 1 });
      search.fullText.mockReturnValue(okAsync(found([row(12)], { seq: 9, createdAt: 90 })));
      search.substring.mockReturnValue(okAsync(found([row(12)], { seq: 9, createdAt: 90 })));

      const page = (await service.search({ query, url, sort, limit: 1, cursor, from: 1 }))._unsafeUnwrap();

      expect(page).toEqual({ hits: [hitOf(row(12))], nextCursor: next });
    });

    it.each(['new', 'old'] as const)('goes on from the last hit when a %s page is full', async (sort) => {
      const { service, search } = setup();
      search.fullText.mockReturnValue(okAsync(found([row(12), row(11)], { seq: 9, createdAt: 90 })));

      const page = (await service.search({ query: 'abc', url, sort, limit: 1 }))._unsafeUnwrap();

      expect(page.nextCursor).toBe(encodeSearchCursor(sort, { score: 0, seq: 12, ceiling: 0, start: 0 }));
    });

    it('moves searched_from past the posts relevance left unchecked', async () => {
      const { service, search } = setup();
      search.fullTextStart.mockReturnValue(okAsync(70));
      search.fullText.mockReturnValue(okAsync(found([row(12)], { seq: 9, createdAt: 90 })));

      expect(await service.search({ query: 'abc', url, ...relevance })).toEqual(ok({ hits: [hitOf(row(12))], nextCursor: null, searchedFrom: 91 }));
    });

    it('bounds a short query by its posts first, then by the URLs to check', async () => {
      const { service, search } = setup();
      search.scanStart.mockReturnValue(okAsync(LONG_AGO + 5));
      search.substringStart.mockReturnValue(okAsync(LONG_AGO + 9));

      expect(await service.search({ query: '猫', url, from: LONG_AGO, ...relevance })).toEqual(ok({ hits: [], nextCursor: null, searchedFrom: LONG_AGO + 9 }));
      expect(search.substringStart).toHaveBeenCalledExactlyOnceWith({ patterns: ['%猫%'], words: ['猫'], since: LONG_AGO + 5 }, { url, from: LONG_AGO }, URL_CHECK_POSTS);
      expect(search.substring.mock.lastCall?.[0]).toMatchObject({ since: LONG_AGO + 9 });
    });

    it('bounds a short query without dates within its 30 days', async () => {
      const { service, search } = setup();

      expect(await service.search({ query: '猫', url, ...relevance })).toEqual(ok({ hits: [], nextCursor: null, searchedFrom: MONTH_AGO }));
      expect(search.scanStart).not.toHaveBeenCalled();
      expect(search.substringStart.mock.lastCall?.[0]).toEqual({ patterns: ['%猫%'], words: ['猫'], since: MONTH_AGO, newest: SHORT_QUERY_SCAN_LIMIT });
    });

    it.each(['abc', '猫'])('reads all of one thread for %s, which holds at most 1000 posts', async (query) => {
      const { service, search } = setup();

      expect(await service.search({ query, url, threadID: 'T' as ThreadID, from: 5, ...relevance })).toEqual(ok({ hits: [], nextCursor: null }));
      expect(search.scanStart).not.toHaveBeenCalled();
      expect(search.fullTextStart).not.toHaveBeenCalled();
      expect(search.substringStart).not.toHaveBeenCalled();
    });
  });
});
