import { BoardNotFoundError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import type { BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { BoardActivityRepository, HotRepository, HotRow, LatestRepository, MentionRepository, MentionRow, PostSummaryRow } from '../../repositories/ports';
import { SHORT_QUERY_PAGED_POSTS, SHORT_QUERY_SCAN_LIMIT, SHORT_QUERY_SCAN_POSTS, SHORT_QUERY_WINDOW_MS, WALKED_POSTS } from '../search/keyword';
import type { SharedCounts } from '../shared-counts';
import { fakeBoards, NOW, SLUG } from '../write.fixture';
import { createSocialService } from './index';

const TRIP = 'AbCdEfGhIj' as Trip;
/** The shared count was taken this long before the request. */
const COUNTED_AT = NOW - 40_000;

const summary = (seq: number): PostSummaryRow => ({
  seq,
  threadID: 'T' as ThreadID,
  board: SLUG,
  title: 't',
  no: seq as PostNo,
  author: { name: 'a', trip: null },
  excerpt: 'e',
  createdAt: seq,
});

const mention = (seq: number, kind: MentionRow['kind'] = 'mention'): MentionRow => ({ ...summary(seq), kind });

const hotRow = (id: string, count: number, lastPostedAt = 1): HotRow => ({ id: id as ThreadID, board: SLUG, title: id, postCount: 10, lastPostedAt, count });

const setup = () => {
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync({ slug, title: '', description: '', createdAt: 0, lastPostedAt: 0 }) : errAsync(new BoardNotFoundError(slug))));
  const mentions = { page: vi.fn<MentionRepository['page']>(() => okAsync([])) };
  const latest = {
    latest: vi.fn<LatestRepository['latest']>(() => okAsync({ rows: [], stopped: null })),
    recentStart: vi.fn<LatestRepository['recentStart']>(() => okAsync(null)),
    oldest: vi.fn<LatestRepository['oldest']>(() => okAsync(0)),
  };
  const hot = { open: vi.fn<HotRepository['open']>(() => okAsync([])) };
  const activity = { list: vi.fn<BoardActivityRepository['list']>(() => okAsync([])) };
  const counts = {
    postsPerThread: vi.fn<SharedCounts['postsPerThread']>(() => okAsync({ until: COUNTED_AT, counts: [] })),
    postsPerThreadUntil: vi.fn<SharedCounts['postsPerThreadUntil']>((_window, until) => okAsync({ until, counts: [] })),
    threadsPerBoard: vi.fn<SharedCounts['threadsPerBoard']>(() => okAsync([])),
  };
  /** The counted threads, of which `open` are still open. */
  const count = (rows: readonly HotRow[], open = rows) => {
    const candidates = rows.map(({ id, count: n, lastPostedAt }) => ({ id, count: n, lastPostedAt }));
    counts.postsPerThread.mockReturnValue(okAsync({ until: COUNTED_AT, counts: candidates }));
    counts.postsPerThreadUntil.mockImplementation((_window, until) => okAsync({ until, counts: candidates }));
    hot.open.mockImplementation((asked) => okAsync(open.filter((row) => asked.some(({ id }) => id === row.id))));
  };
  const askedIDs = () => hot.open.mock.calls.map(([asked]) => asked.map(({ id }) => id));
  return { boards, mentions, latest, hot, activity, counts, count, askedIDs, service: createSocialService({ boards, mentions, latest, hot, activity, counts, now: () => NOW }) };
};

describe('social.mentions', () => {
  it('reads the first page of a poll with one extra row and fixes the watermark', async () => {
    const { service, mentions } = setup();
    mentions.page.mockReturnValue(okAsync([mention(9), mention(7, 'reply'), mention(5)]));

    expect(await service.mentions({ trip: TRIP, limit: 2 })).toEqual(ok({ mentions: [mention(9), mention(7, 'reply')], nextCursor: 'mc1_7_0_9', nextSince: 'ms1_9' }));
    expect(mentions.page).toHaveBeenCalledWith(TRIP, { floor: 0, before: null, watermark: null }, 3);
  });

  it('defaults the limit to 50 and continues a poll from its cursor', async () => {
    const { service, mentions } = setup();

    expect(await service.mentions({ trip: TRIP, cursor: 'mc1_7_2_9' as MentionCursor })).toEqual(ok({ mentions: [], nextCursor: null, nextSince: 'ms1_9' }));
    expect(mentions.page).toHaveBeenCalledWith(TRIP, { floor: 2, before: 7, watermark: 9 }, 51);
  });

  it('starts a later poll above `since`', async () => {
    const { service, mentions } = setup();

    expect(await service.mentions({ trip: TRIP, since: 'ms1_4' as MentionSince })).toEqual(ok({ mentions: [], nextCursor: null, nextSince: 'ms1_4' }));
    expect(mentions.page).toHaveBeenCalledWith(TRIP, { floor: 4, before: null, watermark: null }, 51);
  });

  it('rejects a bad cursor before reading', async () => {
    const { service, mentions } = setup();

    expect(await service.mentions({ trip: TRIP, cursor: 'x' as MentionCursor })).toEqual(err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }])));
    expect(mentions.page).not.toHaveBeenCalled();
  });

  it('passes a storage failure through', async () => {
    const { service, mentions } = setup();
    const outage = new StorageUnavailableError();
    mentions.page.mockReturnValue(errAsync(outage));

    expect(await service.mentions({ trip: TRIP })).toEqual(err(outage));
  });
});

describe('social.latest', () => {
  it('reads the newest posts across boards with one extra row', async () => {
    const { service, latest } = setup();
    latest.latest.mockReturnValue(okAsync({ rows: [summary(9), summary(8)], stopped: null }));

    expect(await service.latest({ limit: 1 })).toEqual(ok({ posts: [summary(9)], nextCursor: 'l1_9' }));
    expect(latest.latest.mock.calls).toStrictEqual([[{}, undefined, 2, WALKED_POSTS]]);
  });

  it('narrows by trip', async () => {
    const { service, latest } = setup();

    await service.latest({ trip: TRIP });
    expect(latest.latest.mock.calls).toStrictEqual([[{ trip: TRIP }, undefined, 51, WALKED_POSTS]]);
  });

  it.each<{ name: string; query: string; text: unknown; said?: object }>([
    { name: 'full text from 3 characters', query: ' 雑談ス ', text: { kind: 'fullText', words: ['雑談ス'] } },
    { name: 'every word when one has 3', query: '雑談ス v2', text: { kind: 'fullText', words: ['雑談ス', 'v2'] } },
    {
      name: 'excerpts of the last 30 days below 3',
      query: '雑談',
      text: { kind: 'substring', words: ['雑談'], patterns: ['%雑談%'], since: NOW - SHORT_QUERY_WINDOW_MS, newest: SHORT_QUERY_SCAN_LIMIT },
      said: { searchedFrom: NOW - SHORT_QUERY_WINDOW_MS },
    },
  ])('narrows by text: $name', async ({ query, text, said }) => {
    const { service, latest } = setup();

    expect(await service.latest({ query, board: SLUG, cursor: 'l1_a' })).toEqual(ok({ posts: [], nextCursor: null, ...said }));
    expect(latest.latest).toHaveBeenCalledWith({ board: SLUG, text }, 10, 51, WALKED_POSTS);
  });

  it.each([
    ['30 days hold fewer posts', -1, 0],
    ['they start with 30 days', 0, 0],
    ['30 days hold more posts', 7, 7],
  ])('looks for a short query among the newest posts, and says from when if %s', async (_name, recent, since) => {
    const { service, latest } = setup();
    latest.recentStart.mockReturnValue(okAsync(NOW - SHORT_QUERY_WINDOW_MS + recent));

    expect(await service.latest({ query: '雑談' })).toEqual(ok({ posts: [], nextCursor: null, searchedFrom: NOW - SHORT_QUERY_WINDOW_MS + since }));
    expect(latest.recentStart).toHaveBeenCalledExactlyOnceWith(SHORT_QUERY_SCAN_POSTS);
    expect(latest.latest.mock.lastCall?.[0].text).toMatchObject({ since: NOW - SHORT_QUERY_WINDOW_MS + since });
  });

  it('says nothing of a board whose posts all lie within the 30 days, on its later pages too', async () => {
    const { service, latest } = setup();
    latest.oldest.mockReturnValue(okAsync(NOW - SHORT_QUERY_WINDOW_MS));
    latest.latest.mockReturnValue(okAsync({ rows: [summary(12), summary(11)], stopped: null }));

    const first = (await service.latest({ query: '雑談', limit: 1 }))._unsafeUnwrap();
    const second = (await service.latest({ query: '雑談', limit: 1, cursor: first.nextCursor ?? undefined }))._unsafeUnwrap();

    expect([first, second].map((page) => 'searchedFrom' in page)).toEqual([false, false]);
    expect(latest.latest.mock.lastCall?.[0].text).toMatchObject({ since: 0 });
  });

  it.each([
    ['keeps the start of the first page', null, 7],
    ['moves it up when more was written than a page may read', 9, 9],
    ['keeps it when that is later', 5, 7],
  ])('%s', async (_name, limit, since) => {
    const { service, latest } = setup();
    const start = NOW - SHORT_QUERY_WINDOW_MS;
    latest.recentStart.mockReturnValue(okAsync(limit === null ? null : start + limit));

    const page = (await service.latest({ query: '雑談', cursor: `l1_5~${(start + 7).toString(36)}` }))._unsafeUnwrap();

    expect(latest.recentStart).toHaveBeenCalledExactlyOnceWith(SHORT_QUERY_PAGED_POSTS);
    expect(latest.latest).toHaveBeenCalledWith({ text: expect.objectContaining({ since: start + since }) }, 5, expect.any(Number), WALKED_POSTS);
    expect(page.searchedFrom).toBe(start + since);
  });

  it('goes on with the first post a full-text query did not look at, and says from when', async () => {
    const { service, latest } = setup();
    latest.latest.mockReturnValue(okAsync({ rows: [summary(12)], stopped: { seq: 9, createdAt: 90 } }));

    expect(await service.latest({ query: 'abc', limit: 1 })).toEqual(ok({ posts: [summary(12)], nextCursor: 'l1_a', searchedFrom: 91 }));
  });

  it.each([undefined, 'abc'])('does not look for a start for the query %j', async (query) => {
    const { service, latest } = setup();

    await service.latest(query === undefined ? {} : { query });
    expect(latest.recentStart).not.toHaveBeenCalled();
  });

  it.each<{ name: string; input: Parameters<ReturnType<typeof setup>['service']['latest']>[0]; error: unknown }>([
    { name: 'a bad cursor', input: { cursor: 'x' }, error: new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]) },
    { name: 'a blank query', input: { query: '  ' }, error: new ValidationError([{ path: 'query', message: 'query is empty' }]) },
    { name: 'a missing board', input: { board: 'gone' as BoardSlug }, error: new BoardNotFoundError('gone' as BoardSlug) },
  ])('rejects $name before reading', async ({ input, error }) => {
    const { service, latest } = setup();

    expect(await service.latest(input)).toEqual(err(error));
    expect(latest.latest).not.toHaveBeenCalled();
  });
});

describe('social.hot', () => {
  const ids = (page: { readonly threads: readonly HotRow[] }) => page.threads.map((row) => row.id);

  it('takes the shared count of the window, ranks momentum by count, then latest post, then id, and reports the rate per day', async () => {
    const { service, counts, count } = setup();
    count([hotRow('A', 2), hotRow('B', 6), hotRow('C', 2, 5)]);

    expect(await service.hot({ window: '1h', sort: 'momentum' })).toEqual(
      ok({
        threads: [
          { ...hotRow('B', 6), ratePerDay: 144 },
          { ...hotRow('C', 2, 5), ratePerDay: 48 },
          { ...hotRow('A', 2), ratePerDay: 48 },
        ],
        nextCursor: null,
      }),
    );
    expect(counts.postsPerThread.mock.calls).toEqual([['1h']]);
    expect(counts.postsPerThreadUntil).not.toHaveBeenCalled();
  });

  it('ranks latest by the latest post, then id', async () => {
    const { service, count } = setup();
    count([hotRow('A', 9, 1), hotRow('B', 1, 7), hotRow('C', 2, 7)]);

    expect((await service.hot({ window: '24h', sort: 'latest' })).map(ids)).toEqual(ok(['C', 'B', 'A']));
  });

  it('keeps `limit`, and hands out a cursor that ends where the count did, not now', async () => {
    const { service, count } = setup();
    count([hotRow('A', 3), hotRow('B', 2)]);

    expect(await service.hot({ window: '7d', sort: 'momentum', limit: 1 })).toEqual(ok({ threads: [{ ...hotRow('A', 3), ratePerDay: 3 / 7 }], nextCursor: `h1_mw_${COUNTED_AT.toString(36)}_3_1_A` }));
  });

  it('reads the best threads only, twice the page', async () => {
    const { service, count, askedIDs } = setup();
    count(['A', 'B', 'C', 'D', 'E'].map((id, index) => hotRow(id, 9 - index)));

    expect((await service.hot({ window: '24h', sort: 'momentum', limit: 1 })).map(ids)).toEqual(ok(['A']));
    expect(askedIDs()).toEqual([['A', 'B', 'C', 'D']]);
  });

  it('reads once when just enough of the best are open for the page and the next cursor', async () => {
    const { service, count, askedIDs } = setup();
    count(
      ['A', 'B', 'C', 'D', 'E'].map((id, index) => hotRow(id, 9 - index)),
      [hotRow('C', 7), hotRow('D', 6)],
    );

    expect((await service.hot({ window: '24h', sort: 'momentum', limit: 1 })).map(ids)).toEqual(ok(['C']));
    expect(askedIDs()).toEqual([['A', 'B', 'C', 'D']]);
  });

  it('reads the rest when too few of the best are still open', async () => {
    const { service, count, askedIDs } = setup();
    const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((id, index) => hotRow(id, 9 - index));
    count(rows, [hotRow('F', 4), hotRow('E', 5), hotRow('D', 6)]);

    const page = await service.hot({ window: '24h', sort: 'momentum', limit: 1 });

    expect(page.map(ids)).toEqual(ok(['D']));
    expect(page.map(({ nextCursor }) => nextCursor)).toEqual(ok(`h1_md_${COUNTED_AT.toString(36)}_6_1_D`));
    expect(askedIDs()).toEqual([
      ['A', 'B', 'C', 'D'],
      ['E', 'F'],
    ]);
  });

  it('reads once when every counted thread was asked for', async () => {
    const { service, count, askedIDs } = setup();
    count(
      ['A', 'B', 'C', 'D'].map((id, index) => hotRow(id, 9 - index)),
      [],
    );

    expect(await service.hot({ window: '24h', sort: 'momentum', limit: 1 })).toEqual(ok({ threads: [], nextCursor: null }));
    expect(askedIDs()).toEqual([['A', 'B', 'C', 'D']]);
  });

  it.each([
    { name: 'board', input: { board: SLUG }, filter: { board: SLUG } },
    { name: 'a title with an indexed query', input: { query: ' 5%_ ' }, filter: { title: { kind: 'fullText', needle: '5%_' } } },
    { name: 'a title with a query too short for the index', input: { query: '5%' }, filter: { title: { kind: 'substring', pattern: '%5\\%%' } } },
  ])('narrows by $name among every counted thread at once', async ({ input, filter }) => {
    const { service, hot, count, askedIDs } = setup();
    count(['A', 'B', 'C', 'D', 'E'].map((id, index) => hotRow(id, 9 - index)));

    await service.hot({ window: '24h', sort: 'momentum', limit: 1, ...input });

    expect(askedIDs()).toEqual([['A', 'B', 'C', 'D', 'E']]);
    expect(hot.open.mock.calls[0]?.[1]).toStrictEqual(filter);
  });

  it.each([
    { sort: 'momentum', cursor: 'h1_md_rs_3_ri_A', nextCursor: 'h1_md_rs_2_2_B' },
    { sort: 'latest', cursor: 'h1_ld_rs_ri_A', nextCursor: 'h1_ld_rs_2_B' },
  ] as const)('$sort continues from the cursor over the window the first page fixed', async ({ sort, cursor, nextCursor }) => {
    const { service, counts, count, askedIDs } = setup();
    count([hotRow('C', 1), hotRow('B', 2, 2), hotRow('A', 3, 990)]);

    expect(await service.hot({ window: '24h', sort, cursor, limit: 1 })).toEqual(ok({ threads: [{ ...hotRow('B', 2, 2), ratePerDay: 2 }], nextCursor }));
    expect(counts.postsPerThreadUntil.mock.calls).toEqual([['24h', 1000]]);
    expect(counts.postsPerThread).not.toHaveBeenCalled();
    expect(askedIDs()).toEqual([['B', 'C']]);
  });

  it('passes a failed count through', async () => {
    const { service, counts } = setup();
    const outage = new StorageUnavailableError();
    counts.postsPerThread.mockReturnValue(errAsync(outage));

    expect(await service.hot({ window: '24h', sort: 'latest' })).toEqual(err(outage));
  });

  it.each<{ name: string; input: Parameters<ReturnType<typeof setup>['service']['hot']>[0]; error: unknown }>([
    { name: 'a blank query', input: { window: '24h', sort: 'momentum', query: ' ' }, error: new ValidationError([{ path: 'query', message: 'query is empty' }]) },
    { name: 'a missing board', input: { window: '24h', sort: 'momentum', board: 'gone' as BoardSlug }, error: new BoardNotFoundError('gone' as BoardSlug) },
    { name: 'a latest cursor for momentum', input: { window: '24h', sort: 'momentum', cursor: 'h1_ld_rs_ri_A' }, error: new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]) },
    { name: 'a momentum cursor for latest', input: { window: '24h', sort: 'latest', cursor: 'h1_md_rs_3_ri_A' }, error: new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]) },
    { name: 'a cursor of another window', input: { window: '1h', sort: 'latest', cursor: 'h1_ld_rs_ri_A' }, error: new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]) },
    {
      name: 'a cursor whose window ends after now',
      input: { window: '24h', sort: 'latest', cursor: `h1_ld_${(NOW + 1).toString(36)}_${NOW.toString(36)}_A` },
      error: new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]),
    },
  ])('rejects $name before reading', async ({ input, error }) => {
    const { service, hot, counts } = setup();

    expect(await service.hot(input)).toEqual(err(error));
    expect([hot.open, counts.postsPerThread, counts.postsPerThreadUntil].map((read) => read.mock.calls)).toEqual([[], [], []]);
  });
});

describe('social.boardActivity', () => {
  it('lists up to 200 boards by activity with their shared thread counts, 0 for a board without one', async () => {
    const { service, activity, counts } = setup();
    const board = (slug: string) => ({ slug: slug as BoardSlug, title: 'n', description: '', createdAt: 0, lastPostedAt: 5 });
    activity.list.mockReturnValue(okAsync([board('news'), board('fresh')]));
    counts.threadsPerBoard.mockReturnValue(
      okAsync([
        { slug: 'gone', threads: 9 },
        { slug: 'news', threads: 2 },
      ]),
    );

    expect(await service.boardActivity()).toEqual(
      ok([
        { board: board('news'), threadCount: 2 },
        { board: board('fresh'), threadCount: 0 },
      ]),
    );
    expect(activity.list).toHaveBeenCalledWith(200);
  });
});
