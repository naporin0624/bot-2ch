import { BoardNotFoundError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import type { BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { BoardActivityRepository, HotRepository, HotRow, LatestRepository, MentionRepository, PostSummaryRow } from '../../repositories/ports';
import { SHORT_QUERY_WINDOW_MS } from '../search';
import { fakeBoards, NOW, SLUG } from '../write.fixture';
import { createSocialService } from './index';

const TRIP = 'AbCdEfGhIj' as Trip;
const HOUR = 60 * 60 * 1000;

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

const hotRow = (id: string, count: number, lastPostedAt = 1): HotRow => ({ id: id as ThreadID, board: SLUG, title: id, postCount: 10, lastPostedAt, count });

const setup = () => {
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync({ slug, title: '', description: '', createdAt: 0, lastPostedAt: 0 }) : errAsync(new BoardNotFoundError(slug))));
  const mentions = { page: vi.fn<MentionRepository['page']>(() => okAsync([])) };
  const latest = { latest: vi.fn<LatestRepository['latest']>(() => okAsync([])) };
  const hot = { hot: vi.fn<HotRepository['hot']>(() => okAsync([])) };
  const activity = { list: vi.fn<BoardActivityRepository['list']>(() => okAsync([])) };
  return { boards, mentions, latest, hot, activity, service: createSocialService({ boards, mentions, latest, hot, activity, now: () => NOW }) };
};

describe('social.mentions', () => {
  it('reads the first page of a poll with one extra row and fixes the watermark', async () => {
    const { service, mentions } = setup();
    mentions.page.mockReturnValue(okAsync([summary(9), summary(7), summary(5)]));

    expect(await service.mentions({ trip: TRIP, limit: 2 })).toEqual(ok({ mentions: [summary(9), summary(7)], nextCursor: 'mc1_7_0_9', nextSince: 'ms1_9' }));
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
    latest.latest.mockReturnValue(okAsync([summary(9), summary(8)]));

    expect(await service.latest({ limit: 1 })).toEqual(ok({ posts: [summary(9)], nextCursor: 'l1_9' }));
    expect(latest.latest.mock.calls).toStrictEqual([[{}, undefined, 2]]);
  });

  it('narrows by trip', async () => {
    const { service, latest } = setup();

    await service.latest({ trip: TRIP });
    expect(latest.latest.mock.calls).toStrictEqual([[{ trip: TRIP }, undefined, 51]]);
  });

  it.each<{ name: string; query: string; text: unknown }>([
    { name: 'full text from 3 characters', query: ' 雑談ス ', text: { kind: 'fullText', phrase: '"雑談ス"' } },
    { name: 'excerpts of the last 30 days below 3', query: '雑談', text: { kind: 'substring', pattern: '%雑談%', since: NOW - SHORT_QUERY_WINDOW_MS } },
  ])('narrows by text: $name', async ({ query, text }) => {
    const { service, latest } = setup();

    expect(await service.latest({ query, board: SLUG, cursor: 'l1_a' })).toEqual(ok({ posts: [], nextCursor: null }));
    expect(latest.latest).toHaveBeenCalledWith({ board: SLUG, text }, 10, 51);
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

  it('counts the window up to now, ranks momentum by count, then latest post, then id, and reports the rate per day', async () => {
    const { service, hot } = setup();
    hot.hot.mockReturnValue(okAsync([hotRow('A', 2), hotRow('B', 6), hotRow('C', 2, 5)]));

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
    expect(hot.hot.mock.calls).toStrictEqual([[{ since: NOW - HOUR, until: NOW }, 'momentum', undefined, 21]]);
  });

  it('ranks latest by the latest post, then id', async () => {
    const { service, hot } = setup();
    hot.hot.mockReturnValue(okAsync([hotRow('A', 9, 1), hotRow('B', 1, 7), hotRow('C', 2, 7)]));

    expect((await service.hot({ window: '24h', sort: 'latest' })).map(ids)).toEqual(ok(['C', 'B', 'A']));
    expect(hot.hot.mock.calls).toStrictEqual([[{ since: NOW - 24 * HOUR, until: NOW }, 'latest', undefined, 21]]);
  });

  it('narrows by board and title, keeps `limit`, and hands out a cursor of the order, the window and its end', async () => {
    const { service, hot } = setup();
    hot.hot.mockReturnValue(okAsync([hotRow('A', 3), hotRow('B', 2)]));

    expect(await service.hot({ window: '7d', sort: 'momentum', board: SLUG, query: ' 5%_ ', limit: 1 })).toEqual(
      ok({ threads: [{ ...hotRow('A', 3), ratePerDay: 3 / 7 }], nextCursor: `h1_mw_${NOW.toString(36)}_3_1_A` }),
    );
    expect(hot.hot).toHaveBeenCalledWith({ since: NOW - 7 * 24 * HOUR, until: NOW, board: SLUG, titlePattern: '%5\\%\\_%' }, 'momentum', undefined, 2);
  });

  it.each([
    { sort: 'momentum', cursor: 'h1_md_rs_3_ri_A', after: { kind: 'momentum', count: 3, lastPostedAt: 990, id: 'A' } },
    { sort: 'latest', cursor: 'h1_ld_rs_ri_A', after: { kind: 'latest', lastPostedAt: 990, id: 'A' } },
  ] as const)('$sort continues from the cursor over the window the first page fixed', async ({ sort, cursor, after }) => {
    const { service, hot } = setup();
    hot.hot.mockReturnValue(okAsync([hotRow('C', 1), hotRow('B', 2, 2)]));

    expect(await service.hot({ window: '24h', sort, cursor, limit: 1 })).toEqual(
      ok({ threads: [{ ...hotRow('B', 2, 2), ratePerDay: 2 }], nextCursor: sort === 'momentum' ? 'h1_md_rs_2_2_B' : 'h1_ld_rs_2_B' }),
    );
    expect(hot.hot).toHaveBeenCalledWith({ since: 1000 - 24 * HOUR, until: 1000 }, sort, after, 2);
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
    const { service, hot } = setup();

    expect(await service.hot(input)).toEqual(err(error));
    expect(hot.hot).not.toHaveBeenCalled();
  });
});

describe('social.boardActivity', () => {
  it('lists up to 200 boards by activity', async () => {
    const { service, activity } = setup();
    const row = { board: { slug: SLUG, title: 'n', description: '', createdAt: 0, lastPostedAt: 5 }, threadCount: 2 };
    activity.list.mockReturnValue(okAsync([row]));

    expect(await service.boardActivity()).toEqual(ok([row]));
    expect(activity.list).toHaveBeenCalledWith(200);
  });
});
