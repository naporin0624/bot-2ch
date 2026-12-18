import { BoardNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { SearchRepository } from '../../repositories/ports';
import { fakeBoards, NOW, SLUG } from '../write.fixture';
import { MAX_QUERY_CHARS } from '@bot-2ch/domain/schemas';
import { checkQuery, createSearchService, SEARCH_LIMIT, SHORT_QUERY_WINDOW_MS, toLikePattern, toPhrase } from './index';

const setup = () => {
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync({ slug, title: '', description: '', createdAt: 0 }) : errAsync(new BoardNotFoundError(slug))));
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

describe('search.search', () => {
  it('uses the trigram index from 3 characters, across boards', async () => {
    const { service, search } = setup();
    const hit = { threadID: 'T', board: SLUG, no: 1, title: 't', excerpt: 'e', score: 1 };
    search.fullText.mockReturnValue(okAsync([hit] as never));

    expect(await service.search({ query: ' 雑談ス ' })).toEqual(ok([hit]));
    expect(search.fullText).toHaveBeenCalledWith('"雑談ス"', undefined, SEARCH_LIMIT);
    expect(search.substring).not.toHaveBeenCalled();
  });

  it('falls back to LIKE on recent excerpts below 3 characters, scoped by board', async () => {
    const { service, search } = setup();

    await service.search({ query: '😀x', board: SLUG });

    expect(search.substring).toHaveBeenCalledWith('%😀x%', SLUG, NOW - SHORT_QUERY_WINDOW_MS, SEARCH_LIMIT);
    expect(search.fullText).not.toHaveBeenCalled();
  });

  it('refuses an unknown board and a bad query before searching', async () => {
    const { service, search } = setup();

    expect(await service.search({ query: 'abc', board: 'nope' as BoardSlug })).toEqual(err(new BoardNotFoundError('nope' as BoardSlug)));
    expect((await service.search({ query: ' ' }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(search.fullText).not.toHaveBeenCalled();
  });

  it('answers semantic and hybrid with keyword results in M1', async () => {
    const { service, search } = setup();

    await service.search({ query: 'abc', mode: 'semantic' });

    expect(search.fullText).toHaveBeenCalledOnce();
  });

  it('searches 30 days back for short queries', () => {
    expect(SHORT_QUERY_WINDOW_MS).toBe(2_592_000_000);
  });
});
