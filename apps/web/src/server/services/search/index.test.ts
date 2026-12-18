import { BoardNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { SearchRepository } from '../../repositories/ports';
import { fakeBoards, NOW, SLUG } from '../write.fixture';
import { MAX_QUERY_CHARS } from '@bot-2ch/domain/schemas';
import { encodeSearchCursor } from '@bot-2ch/domain/cursor';
import type { SearchCursor, ThreadID, Trip } from '@bot-2ch/domain/model';
import { RELEVANCE_WINDOW, SEARCH_PAGE } from '@bot-2ch/domain/read-params';
import type { SearchRow } from '../../repositories/ports';
import { checkQuery, createSearchService, SHORT_QUERY_WINDOW_MS, textMatchOf, toLikePattern, toPhrase } from './index';

const setup = () => {
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync({ slug, title: '', description: '', createdAt: 0, lastPostedAt: 0 }) : errAsync(new BoardNotFoundError(slug))));
  const search = {
    fullText: vi.fn<SearchRepository['fullText']>(() => okAsync([])),
    substring: vi.fn<SearchRepository['substring']>(() => okAsync([])),
  };
  return { search, service: createSearchService({ boards, search, now: () => NOW }) };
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

describe('toPhrase / toLikePattern', () => {
  it('quotes the query as one FTS5 phrase', () => {
    expect(toPhrase('a "b" OR c')).toBe('"a ""b"" OR c"');
  });

  it('escapes LIKE wildcards and the escape character', () => {
    expect(toLikePattern('5%_\\x')).toBe('%5\\%\\_\\\\x%');
  });
});

const row = (seq: number, score = 0): SearchRow => ({ seq, threadID: 'T' as ThreadID, board: SLUG, no: 1 as SearchRow['no'], title: 't', excerpt: `e${seq}`, score, ceiling: 30 });
const hitOf = ({ seq: _seq, ceiling: _ceiling, ...hit }: SearchRow) => hit;
const relevance = { sort: 'relevance' } as const;

describe('textMatchOf', () => {
  it.each([
    ['abc', { kind: 'fullText', phrase: '"abc"' }],
    ['😀😀😀', { kind: 'fullText', phrase: '"😀😀😀"' }],
    ['😀x', { kind: 'substring', pattern: '%😀x%' }],
    ['a', { kind: 'substring', pattern: '%a%' }],
  ])('%j', (query, match) => {
    expect(textMatchOf(query)).toEqual(match);
  });
});

describe('search.search', () => {
  it('uses the trigram index from 3 characters, across boards, one page by default', async () => {
    const { service, search } = setup();
    search.fullText.mockReturnValue(okAsync([row(4, 9)]));

    expect(await service.search({ query: ' 雑談ス ', ...relevance })).toEqual(ok({ hits: [hitOf(row(4, 9))], nextCursor: null }));
    expect(search.fullText).toHaveBeenCalledWith({ phrase: '"雑談ス"', needle: '雑談ス' }, {}, { sort: 'relevance', limit: SEARCH_PAGE.default + 1, window: RELEVANCE_WINDOW });
    expect(search.substring).not.toHaveBeenCalled();
  });

  it('falls back to LIKE on recent excerpts below 3 characters, scoped by board', async () => {
    const { service, search } = setup();

    await service.search({ query: '😀x', board: SLUG, sort: 'new' });

    expect(search.substring).toHaveBeenCalledWith(
      { pattern: '%😀x%', needle: '😀x', since: NOW - SHORT_QUERY_WINDOW_MS },
      { board: SLUG },
      { sort: 'new', limit: SEARCH_PAGE.default + 1, window: RELEVANCE_WINDOW },
    );
    expect(search.fullText).not.toHaveBeenCalled();
  });

  it('passes the filters, the limit and the decoded cursor', async () => {
    const { service, search } = setup();
    const filter = { board: SLUG, threadID: 'T' as ThreadID, trip: 'AbCdEfGh_-' as Trip };

    await service.search({ query: 'abc', ...filter, sort: 'old', limit: 2, cursor: encodeSearchCursor('old', { score: 0, seq: 7, ceiling: 0 }) });

    expect(search.fullText).toHaveBeenCalledWith({ phrase: '"abc"', needle: 'abc' }, filter, { sort: 'old', after: { kind: 'seq', seq: 7 }, limit: 3, window: RELEVANCE_WINDOW });
  });

  it.each([
    ['relevance', encodeSearchCursor('relevance', { score: 5, seq: 2, ceiling: 30 })],
    ['new', encodeSearchCursor('new', { score: 5, seq: 2, ceiling: 30 })],
    ['old', encodeSearchCursor('old', { score: 5, seq: 2, ceiling: 30 })],
  ] as const)('gives a %s cursor at the last hit of a full page', async (sort, cursor) => {
    const { service, search } = setup();
    search.fullText.mockReturnValue(okAsync([row(4, 20), row(1, 9), row(2, 5), row(3, 1)]));

    expect(await service.search({ query: 'abc', sort, limit: 3 })).toEqual(ok({ hits: [hitOf(row(4, 20)), hitOf(row(1, 9)), hitOf(row(2, 5))], nextCursor: cursor }));
  });

  it.each([
    [2, [row(1), row(2)]],
    [0, [row(1)]],
  ])('gives no cursor when nothing follows a page of %i', async (limit, rows) => {
    const { service, search } = setup();
    search.fullText.mockReturnValue(okAsync(rows));

    expect((await service.search({ query: 'abc', sort: 'new', limit })).map((page) => page.nextCursor)).toEqual(ok(null));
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

  it('answers semantic and hybrid with keyword results in M1', async () => {
    const { service, search } = setup();

    await service.search({ query: 'abc', mode: 'semantic', ...relevance });

    expect(search.fullText).toHaveBeenCalledOnce();
  });

  it('searches 30 days back for short queries', () => {
    expect(SHORT_QUERY_WINDOW_MS).toBe(2_592_000_000);
  });
});
