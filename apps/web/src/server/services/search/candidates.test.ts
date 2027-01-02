import { decodeCandidateCursor, encodeCandidateCursor, encodeSearchCursor } from '@bot-2ch/domain/cursor';
import { BoardNotFoundError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import type { BoardSlug, PostNo, Trip } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchRepository, SearchRow, SemanticIndex, VectorMatch } from '../../repositories/ports';
import { fakeBoards, NOW, OTHER_ID, SLUG, THREAD_ID } from '../write.fixture';
import type { SearchPage } from '../types';
import { createSearchService } from './index';

const down = new StorageUnavailableError();

const row = (seq: number, no = seq, score = 0): SearchRow => ({ seq, threadID: THREAD_ID, board: SLUG, no: no as PostNo, title: 't', excerpt: `e${seq}`, score, ceiling: 0, correctedBy: [] });
const match = (no: number, similarity: number, chunk = 0): VectorMatch => ({ id: `${THREAD_ID}:${no}:${chunk}`, similarity });

/** D1 with the posts `rows`: candidates answers those asked for, in the order it stores them. */
const setup = (rows: readonly SearchRow[], matches: readonly VectorMatch[], keyword: readonly SearchRow[] = []) => {
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync({ slug, title: '', description: '', createdAt: 0, lastPostedAt: 0 }) : errAsync(new BoardNotFoundError(slug))));
  const search = {
    fullText: vi.fn<SearchRepository['fullText']>(() => okAsync({ rows: keyword, unchecked: null, stopped: null })),
    substring: vi.fn<SearchRepository['substring']>(() => okAsync({ rows: keyword, unchecked: null, stopped: null })),
    scanStart: vi.fn<SearchRepository['scanStart']>(() => okAsync(null)),
    recentStart: vi.fn<SearchRepository['recentStart']>(() => okAsync(null)),
    oldest: vi.fn<SearchRepository['oldest']>(() => okAsync(0)),
    fullTextStart: vi.fn<SearchRepository['fullTextStart']>(() => okAsync(null)),
    substringStart: vi.fn<SearchRepository['substringStart']>(() => okAsync(null)),
    candidates: vi.fn<SearchRepository['candidates']>((wanted) =>
      okAsync(rows.filter(({ seq, threadID, no }) => (wanted.kind === 'seqs' ? wanted.seqs.includes(seq) : wanted.posts.some((post) => post.threadID === threadID && post.no === no)))),
    ),
    hitTexts: vi.fn<SearchRepository['hitTexts']>(() => okAsync([])),
    neighbours: vi.fn<SearchRepository['neighbours']>(() => okAsync([])),
  };
  const index = {
    embed: vi.fn<SemanticIndex['embed']>(() => okAsync([[1, 2]])),
    upsert: vi.fn<SemanticIndex['upsert']>(),
    remove: vi.fn<SemanticIndex['remove']>(),
    nearest: vi.fn<SemanticIndex['nearest']>(() => okAsync(matches)),
  };
  return { boards, search, index, service: createSearchService({ boards, search, index, now: () => NOW }) };
};

const semantic = { query: ' 夜 ', mode: 'semantic', sort: 'relevance' } as const;
const hybrid = { ...semantic, query: '夜中の', mode: 'hybrid' } as const;
const seqs = (page: { readonly hits: readonly { readonly excerpt: string; readonly score: number }[] }) => page.hits.map(({ excerpt, score }) => [Number(excerpt.slice(1)), score]);

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('semantic', () => {
  it('ranks each post by its best chunk, whatever order the index and D1 answer in', async () => {
    const { service, search, index } = setup([row(1), row(2), row(3)], [match(2, 0.4, 1), match(1, 0.7), match(2, 0.9, 3), match(3, 0.7), match(2, 0.5)]);

    const page = (await service.search(semantic))._unsafeUnwrap();

    expect(seqs(page)).toEqual([
      [2, 900],
      [3, 700],
      [1, 700],
    ]);
    expect(page.hits[0]).toEqual({ threadID: THREAD_ID, board: SLUG, no: 2, title: 't', excerpt: 'e2', score: 900, correctedBy: [] });
    expect(page.nextCursor).toBeNull();
    expect(page).not.toHaveProperty('fallback');
    expect(page).not.toHaveProperty('searchedFrom');
    expect(index.embed).toHaveBeenCalledExactlyOnceWith(['夜']);
    expect(search.candidates.mock.calls[0]?.[0]).toEqual({ kind: 'posts', posts: expect.toSatisfy((posts: readonly unknown[]) => posts.length === 3) });
    expect(search.fullText).not.toHaveBeenCalled();
    expect(search.substring).not.toHaveBeenCalled();
  });

  it('hands every filter to the index and to D1, which has the last word', async () => {
    const { service, search, index } = setup([row(1)], [match(1, 0.9), match(2, 0.8)]);
    const filter = { board: SLUG, threadID: OTHER_ID, trip: 'AbCdEfGh_-' as Trip, authorName: 'bot', from: 5, to: 9, hasAttachment: true, url: { kind: 'any' } } as const;

    const page = (await service.search({ ...semantic, ...filter }))._unsafeUnwrap();

    expect(index.nearest).toHaveBeenCalledExactlyOnceWith([1, 2], filter);
    expect(search.candidates).toHaveBeenCalledExactlyOnceWith(expect.anything(), filter);
    expect(seqs(page)).toEqual([[1, 900]]);
  });

  it('hands what is excluded to the index before it picks the nearest, and to D1, on every page', async () => {
    const { service, search, index } = setup([row(1), row(2)], [match(1, 0.9), match(2, 0.8)]);
    const excluded = { excludeBoards: [SLUG], excludeTrips: ['AbCdEfGh_-' as Trip] };

    const { nextCursor } = (await service.search({ ...semantic, ...excluded, limit: 1 }))._unsafeUnwrap();
    await service.search({ ...semantic, ...excluded, limit: 1, cursor: nextCursor ?? undefined });

    expect(index.nearest).toHaveBeenCalledExactlyOnceWith([1, 2], excluded);
    expect(search.candidates.mock.calls.map(([, filter]) => filter)).toEqual([excluded, excluded]);
  });

  it('answers nothing when the index is empty or its ids are not posts', async () => {
    const { service, search } = setup([], [{ id: 'x', similarity: 1 }]);

    expect(await service.search(semantic)).toEqual(ok({ hits: [], nextCursor: null }));
    expect(search.candidates).toHaveBeenCalledExactlyOnceWith({ kind: 'posts', posts: [] }, expect.anything());
  });

  it.each([
    ['new', [3, 2, 1]],
    ['old', [1, 2, 3]],
  ] as const)('orders the candidates by %s', async (sort, order) => {
    const { service } = setup([row(1), row(2), row(3)], [match(1, 0.9), match(3, 0.8), match(2, 0.7)]);

    expect(seqs((await service.search({ ...semantic, sort }))._unsafeUnwrap()).map(([seq]) => seq)).toEqual(order);
  });

  it('refuses a bad query and an unknown board before asking the model', async () => {
    const { service, index } = setup([], []);

    expect((await service.search({ ...semantic, query: ' ' }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(await service.search({ ...semantic, board: 'nope' as BoardSlug })).toEqual(err(new BoardNotFoundError('nope' as BoardSlug)));
    expect(index.embed).not.toHaveBeenCalled();
  });

  it('fails when D1 does, since the keyword search would too', async () => {
    const { service, search } = setup([], [match(1, 1)]);
    search.candidates.mockReturnValue(errAsync(down));

    expect(await service.search(semantic)).toEqual(err(down));
  });
});

describe('pages', () => {
  it('goes through the first ranking without asking the index again', async () => {
    const rows = [row(1), row(2), row(3), row(4), row(5)];
    const { service, index, search } = setup(rows, [match(1, 0.9), match(2, 0.8), match(3, 0.7), match(4, 0.6), match(5, 0.5)]);

    const first = (await service.search({ ...semantic, limit: 2 }))._unsafeUnwrap();
    // A better match written meanwhile changes nothing.
    index.nearest.mockReturnValue(okAsync([match(9, 1)]));
    // A post deleted meanwhile drops out, and its place is filled.
    search.candidates.mockImplementation((wanted) => okAsync(rows.filter(({ seq }) => seq !== 3 && wanted.kind === 'seqs' && wanted.seqs.includes(seq)).toReversed()));
    const second = (await service.search({ ...semantic, limit: 1, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();
    const third = (await service.search({ ...semantic, limit: 1, cursor: second.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([first, second, third].map(seqs)).toEqual([
      [
        [1, 900],
        [2, 800],
      ],
      [[4, 600]],
      [[5, 500]],
    ]);
    expect(third.nextCursor).toBeNull();
    expect(index.nearest).toHaveBeenCalledOnce();
    expect(index.embed).toHaveBeenCalledOnce();
  });

  it('asks D1 with every filter on a later page', async () => {
    const { service, search } = setup([row(1)], []);
    const cursor = encodeCandidateCursor('semantic', 'relevance', { rest: [{ seq: 1, score: 3 }] });

    expect((await service.search({ ...semantic, board: SLUG, cursor })).map(seqs)).toEqual(ok([[1, 3]]));
    expect(search.candidates).toHaveBeenCalledExactlyOnceWith({ kind: 'seqs', seqs: [1] }, { board: SLUG });
  });

  it('shows 50 hits a page by default', async () => {
    const rows = Array.from({ length: 60 }, (_, index) => row(index + 1));
    const { service } = setup(
      rows,
      rows.map(({ no }) => match(no, 0.5)),
    );

    const first = (await service.search(semantic))._unsafeUnwrap();
    const second = (await service.search({ ...semantic, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([first.hits.length, second.hits.length]).toEqual([50, 10]);
  });

  it('refuses the cursor of another mode or sort, a bad query and an unknown board', async () => {
    const { service, search } = setup([row(1)], []);
    const cursor = encodeCandidateCursor('hybrid', 'relevance', { rest: [{ seq: 1, score: 3 }] });
    const badCursor = err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]));

    expect(await service.search({ ...semantic, cursor })).toEqual(badCursor);
    expect(await service.search({ ...hybrid, sort: 'new', cursor })).toEqual(badCursor);
    expect(await service.search({ ...hybrid, mode: 'keyword', cursor })).toEqual(badCursor);
    expect((await service.search({ ...hybrid, query: ' ', cursor }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(await service.search({ ...hybrid, board: 'nope' as BoardSlug, cursor })).toEqual(err(new BoardNotFoundError('nope' as BoardSlug)));
    expect(search.candidates).not.toHaveBeenCalled();
  });
});

describe('hybrid', () => {
  it('puts a post that both halves found first', async () => {
    const { service, search } = setup([row(1), row(2)], [match(1, 0.9), match(2, 0.8)], [row(3, 3, 77), row(2, 2, 5)]);

    const page = (await service.search(hybrid))._unsafeUnwrap();

    expect(seqs(page)).toEqual([
      [2, 984],
      [3, 500],
      [1, 500],
    ]);
    expect(page).not.toHaveProperty('searchedFrom');
    expect(search.fullText).toHaveBeenCalledExactlyOnceWith(expect.anything(), {}, { sort: 'relevance', limit: 100, window: 1000, checked: 2000, walked: 5000 });
  });

  it.each([
    [hybrid, [{ words: ['夜中の', '猫 集会'] }]],
    [semantic, []],
  ])('asks the model for the query as it is written, and the keyword half for its words: $mode', async (input, keyword) => {
    const { service, search, index } = setup([], []);

    await service.search({ ...input, query: '夜中の "猫 集会"' });

    expect(index.embed).toHaveBeenCalledExactlyOnceWith(['夜中の "猫 集会"']);
    expect(search.fullText.mock.calls.map(([match]) => match)).toEqual(keyword);
  });

  it('gives the place of a deleted post to the next one, as if the index had not named it', async () => {
    const { service } = setup([row(1)], [match(9, 0.95), match(1, 0.9), match(8, 0.5)]);

    expect(seqs((await service.search(hybrid))._unsafeUnwrap())).toEqual([[1, 500]]);
  });

  it('is the keyword hits in their order when nothing is embedded yet, by the sort asked for', async () => {
    const { service, search } = setup([], [], [row(3), row(9), row(1)]);

    expect(seqs((await service.search({ ...hybrid, sort: 'old' }))._unsafeUnwrap()).map(([seq]) => seq)).toEqual([1, 3, 9]);
    expect(search.fullText.mock.calls[0]?.[2].sort).toBe('relevance');
  });

  it('says on every page from when the keyword half searched', async () => {
    const { service, search } = setup([row(1), row(2)], [match(1, 0.9), match(2, 0.8)]);
    search.scanStart.mockReturnValue(okAsync(500));
    const input = { ...hybrid, query: '夜', from: 3, limit: 1 };

    const first = (await service.search(input))._unsafeUnwrap();
    const second = (await service.search({ ...input, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([first.searchedFrom, second.searchedFrom]).toEqual([500, 500]);
  });

  it('says so when the keyword half left posts unchecked for a URL', async () => {
    const { service, search } = setup([], []);
    search.fullText.mockReturnValue(okAsync({ rows: [row(3)], unchecked: { seq: 2, createdAt: 40 }, stopped: null }));

    expect((await service.search({ ...hybrid, url: { kind: 'any' } }))._unsafeUnwrap().searchedFrom).toBe(41);
  });

  it('says so when the keyword half stopped before the oldest post, on every page', async () => {
    const { service, search } = setup([row(1), row(2)], [match(1, 0.9), match(2, 0.8)]);
    search.fullText.mockReturnValue(okAsync({ rows: [], unchecked: null, stopped: { seq: 2, createdAt: 40 } }));
    const first = (await service.search({ ...hybrid, limit: 1 }))._unsafeUnwrap();
    const second = (await service.search({ ...hybrid, limit: 1, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([first.searchedFrom, second.searchedFrom]).toEqual([41, 41]);
  });

  it('fails when the keyword half fails', async () => {
    const { service, search } = setup([], []);
    search.fullText.mockReturnValue(errAsync(down));

    expect(await service.search(hybrid)).toEqual(err(down));
  });
});

describe('fallback', () => {
  const keywordRows = [row(5, 5, 50), row(4, 4, 40)];

  it.each(['semantic', 'hybrid'] as const)('answers %s by keyword and says so without an index', async (mode) => {
    const { boards, search } = setup([], [], keywordRows);
    const service = createSearchService({ boards, search, index: undefined, now: () => NOW });

    const page = (await service.search({ ...hybrid, mode, sort: 'new', limit: 1 }))._unsafeUnwrap();

    expect(seqs(page)).toEqual([[5, 50]]);
    expect(page.fallback).toBe('semantic_off');
    expect(page.nextCursor).toBe(encodeSearchCursor('new', { score: 50, seq: 5, ceiling: 0 }));
    expect(logged).not.toHaveBeenCalled();
    // The cursor goes on under the same mode.
    const next = (await service.search({ ...hybrid, mode, sort: 'new', limit: 1, cursor: page.nextCursor ?? undefined }))._unsafeUnwrap();
    expect(next.fallback).toBe('semantic_off');
    expect(search.fullText.mock.calls[1]?.[2].after).toEqual({ kind: 'seq', seq: 5 });
  });

  it.each(['embed', 'nearest'] as const)('answers by keyword and says so when %s fails', async (method) => {
    const { service, index } = setup([], [], keywordRows);
    index[method].mockImplementation(() => errAsync<never, StorageUnavailableError>(down));

    const page = (await service.search(hybrid))._unsafeUnwrap();

    expect(page.fallback).toBe('semantic_failed');
    expect(seqs(page)).toEqual([
      [5, 50],
      [4, 40],
    ]);
    expect(logged).toHaveBeenCalledExactlyOnceWith('[search] semantic search failed, answering by keyword', down);
  });

  it('stays with the keyword results on later pages, even when the index is back', async () => {
    const { service, index } = setup([], [], keywordRows);

    const page = (await service.search({ ...hybrid, cursor: encodeSearchCursor('relevance', { score: 9, seq: 9, ceiling: 9 }) }))._unsafeUnwrap();

    expect(page.fallback).toBe('semantic_failed');
    expect(index.embed).not.toHaveBeenCalled();
  });

  it('goes on with a semantic cursor when the index is gone', async () => {
    const { boards, search } = setup([row(1)], []);
    const service = createSearchService({ boards, search, index: undefined, now: () => NOW });
    const cursor = encodeCandidateCursor('semantic', 'relevance', { rest: [{ seq: 1, score: 3 }] });

    expect((await service.search({ ...semantic, cursor })).map(({ hits, fallback }) => [hits.length, fallback])).toEqual(ok([1, undefined]));
    expect(decodeCandidateCursor(cursor, 'semantic', 'relevance').isOk()).toBe(true);
  });
});

describe('context', () => {
  /** One post after each hit, numbered 100 past it. */
  const after: SearchRepository['neighbours'] = (hits) =>
    okAsync(hits.map(({ no }, hit) => ({ hit, post: { no: (no + 100) as PostNo, author: { name: 'a', trip: null }, excerpt: 'near', createdAt: 1 } })));
  const contexts = (page: SearchPage) => page.hits.map(({ no, context }) => [no, context?.map((post) => post.no)]);

  it.each(['semantic', 'hybrid'] as const)('comes with every %s page, of that page alone, and changes nothing else', async (mode) => {
    const { service, search } = setup([row(1), row(2)], [match(1, 0.9), match(2, 0.8)]);
    search.neighbours.mockImplementation(after);
    const input = { ...hybrid, mode, limit: 1 };

    const plain = (await service.search(input))._unsafeUnwrap();
    expect(search.neighbours).not.toHaveBeenCalled();
    const first = (await service.search({ ...input, context: 2 }))._unsafeUnwrap();
    const second = (await service.search({ ...input, context: 1, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([contexts(first), contexts(second)]).toEqual([[[1, [101]]], [[2, [102]]]]);
    expect({ ...first, hits: first.hits.map(({ context: _context, ...hit }) => hit) }).toEqual(plain);
    expect(search.neighbours.mock.calls.map(([hits, reach]) => [hits.map(({ no }) => no), reach])).toEqual([
      [[1], 2],
      [[2], 1],
    ]);
  });

  it('comes with the keyword results of a fallback too, read once', async () => {
    const { service, search, index } = setup([], [], [row(5), row(4)]);
    search.neighbours.mockImplementation(after);
    index.embed.mockReturnValue(errAsync(down));

    const failed = (await service.search({ ...hybrid, context: 1 }))._unsafeUnwrap();

    expect([failed.fallback, contexts(failed)]).toEqual([
      'semantic_failed',
      [
        [5, [105]],
        [4, [104]],
      ],
    ]);
    expect(search.neighbours).toHaveBeenCalledOnce();
  });

  it('comes with the keyword results without an index', async () => {
    const { boards, search } = setup([], [], [row(5)]);
    search.neighbours.mockImplementation(after);
    const service = createSearchService({ boards, search, index: undefined, now: () => NOW });

    const page = (await service.search({ ...semantic, query: 'abc', context: 1 }))._unsafeUnwrap();

    expect([page.fallback, contexts(page)]).toEqual(['semantic_off', [[5, [105]]]]);
  });
});

it('keyword search never asks the index', async () => {
  const { service, index } = setup([], [], [row(1)]);

  expect((await service.search({ query: 'abc', mode: 'keyword', sort: 'relevance' }))._unsafeUnwrap()).not.toHaveProperty('fallback');
  await service.search({ query: 'abc', sort: 'relevance' });
  expect(index.embed).not.toHaveBeenCalled();
});
