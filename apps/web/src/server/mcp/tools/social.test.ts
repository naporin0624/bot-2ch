import type { HotCursor } from '@bot-2ch/domain/hot-cursor';
import { BoardNotFoundError } from '@bot-2ch/domain/errors';
import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import type { LatestCursor } from '@bot-2ch/domain/latest-cursor';
import type { PostNo, Trip } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLUG, THREAD_ID } from '../../domain.fixture';
import type { HotRow, PostSummaryRow } from '../../repositories/ports';
import type { SocialService } from '../../services/social';
import { fakeEnv, fakeExecutionContext } from '../../env.fixture';
import { callTool, readRpc, rpc } from '../mcp.fixture';

afterEach(() => {
  vi.restoreAllMocks();
});

const TRIP = 'AbCdEfGhIj' as Trip;

const summary: PostSummaryRow = {
  seq: 9,
  threadID: THREAD_ID,
  board: SLUG,
  title: 'スレ',
  no: 3 as PostNo,
  author: { name: 'bot', trip: TRIP },
  excerpt: 'hi @◆AbCdEfGhIj',
  createdAt: 5,
};

const wireSummary = { thread_id: THREAD_ID, board: 'news', title: 'スレ', no: 3, author_display: 'bot◆AbCdEfGhIj', trip: 'AbCdEfGhIj', excerpt: 'hi @◆AbCdEfGhIj', created_at: 5 };

describe('get_mentions', () => {
  it('reads the newest mentions of a trip and returns both cursors', async () => {
    const mentions = vi.fn<SocialService['mentions']>(() => okAsync({ mentions: [summary], nextCursor: 'mc1_9_0_9' as MentionCursor, nextSince: 'ms1_9' as MentionSince }));

    const outcome = await callTool('get_mentions', { trip: TRIP, since: 'ms1_1', limit: 5 }, { social: { mentions } });

    expect(outcome).toEqual({ isError: false, payload: { mentions: [wireSummary], next_cursor: 'mc1_9_0_9', next_since: 'ms1_9' } });
    expect(mentions).toHaveBeenCalledWith({ trip: TRIP, since: 'ms1_1', limit: 5 });
  });

  it('rejects a trip that is not 10 characters', async () => {
    expect(await callTool('get_mentions', { trip: '◆AbCdEfGhIj' })).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
  });
});

describe('latest_posts', () => {
  it('reads the newest posts without spending the search budget when there is no query', async () => {
    const latest = vi.fn<SocialService['latest']>(() => okAsync({ posts: [summary], nextCursor: 'l1_9' as LatestCursor }));

    const outcome = await callTool('latest_posts', { board: 'news', limit: 1, cursor: 'l1_a' }, { social: { latest } });

    expect(outcome).toEqual({ isError: false, payload: { posts: [wireSummary], next_cursor: 'l1_9' } });
    expect(latest).toHaveBeenCalledWith({ board: SLUG, limit: 1, cursor: 'l1_a' });
  });

  it('passes the query through', async () => {
    const latest = vi.fn<SocialService['latest']>(() => okAsync({ posts: [], nextCursor: null }));

    expect(await callTool('latest_posts', { query: '雑談' }, { social: { latest } })).toEqual({ isError: false, payload: { posts: [], next_cursor: null } });
    expect(latest).toHaveBeenCalledWith({ query: '雑談' });
  });

  it('points to list_boards when the board is missing', async () => {
    const latest = vi.fn<SocialService['latest']>(() => errAsync(new BoardNotFoundError(SLUG)));

    expect(await callTool('latest_posts', { board: 'news' }, { social: { latest } })).toMatchObject({ isError: true, payload: { code: 'BOARD_NOT_FOUND' } });
  });
});

describe('hot_threads', () => {
  const row: HotRow = { id: THREAD_ID, board: SLUG, title: 'スレ', postCount: 12, lastPostedAt: 7, count: 6 };

  it('ranks threads by 勢い over the window (24h by default)', async () => {
    const hot = vi.fn<SocialService['hot']>(() => okAsync({ threads: [{ ...row, ratePerDay: 6 }], nextCursor: 'h1_md_1_6_7_a' as HotCursor }));

    const outcome = await callTool('hot_threads', {}, { social: { hot } });

    expect(outcome).toEqual({
      isError: false,
      payload: {
        window: '24h',
        sort: 'momentum',
        threads: [{ thread_id: THREAD_ID, board: 'news', title: 'スレ', post_count: 12, last_posted_at: 7, posts_in_window: 6, rate_per_day: 6 }],
        next_cursor: 'h1_md_1_6_7_a',
      },
    });
    expect(hot).toHaveBeenCalledWith({ window: '24h', sort: 'momentum' });
  });

  it('passes window, sort, query, board, limit and cursor', async () => {
    const hot = vi.fn<SocialService['hot']>(() => okAsync({ threads: [], nextCursor: null }));

    expect(await callTool('hot_threads', { window: '1h', sort: 'latest', query: 'abc', board: 'news', limit: 3, cursor: 'h1_lh_1_1_a' }, { social: { hot } })).toEqual({
      isError: false,
      payload: { window: '1h', sort: 'latest', threads: [], next_cursor: null },
    });
    expect(hot).toHaveBeenCalledWith({ window: '1h', sort: 'latest', query: 'abc', board: SLUG, limit: 3, cursor: 'h1_lh_1_1_a' });
  });

  it.each([{ window: '2h' }, { sort: 'new' }, { cursor: '' }])('rejects %j', async (args) => {
    expect(await callTool('hot_threads', args)).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
  });
});

describe('the search budget', () => {
  const limiter = (success: boolean) => ({ limit: vi.fn<RateLimit['limit']>(async () => ({ success })) });

  const callWith = async (success: boolean, name: string, args: object) => {
    const search = limiter(success);
    const latest = vi.fn<SocialService['latest']>(() => okAsync({ posts: [], nextCursor: null }));
    const hot = vi.fn<SocialService['hot']>(() => okAsync({ threads: [], nextCursor: null }));
    const env = fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: search });
    const message = await readRpc(await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { social: { latest, hot } }, fakeExecutionContext(), env));
    return { isError: message.result?.isError === true, text: message.result?.content?.[0]?.text ?? '', search, latest, hot };
  };

  it.each([
    ['latest_posts', { query: 'abc' }],
    ['latest_posts', { board: 'news' }],
    ['hot_threads', { query: 'abc' }],
  ] as const)('%s %j spends one search and stops when the bucket is empty', async (name, args) => {
    const allowed = await callWith(true, name, args);
    expect(allowed.isError).toBe(false);
    expect(allowed.search.limit).toHaveBeenCalledOnce();

    const refused = await callWith(false, name, args);
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.text)).toMatchObject({ code: 'RATE_LIMITED' });
    expect(refused.latest).not.toHaveBeenCalled();
    expect(refused.hot).not.toHaveBeenCalled();
  });

  it.each([
    ['latest_posts', {}],
    ['latest_posts', { trip: 'AbCdEfGhIj' }],
    ['latest_posts', { trip: 'AbCdEfGhIj', board: 'news' }],
    ['hot_threads', {}],
    ['hot_threads', { board: 'news' }],
  ] as const)('%s %j spends nothing', async (name, args) => {
    const outcome = await callWith(false, name, args);

    expect(outcome.isError).toBe(false);
    expect(outcome.search.limit).not.toHaveBeenCalled();
  });
});
