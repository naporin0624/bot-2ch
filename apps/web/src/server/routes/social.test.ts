import type { HotCursor } from '@bot-2ch/domain/hot-cursor';
import { BoardNotFoundError } from '@bot-2ch/domain/errors';
import type { LatestCursor } from '@bot-2ch/domain/latest-cursor';
import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { quietDeps, requestApp } from '../app.fixture';
import { SLUG, THREAD_ID } from '../domain.fixture';
import { fakeEnv, fakeExecutionContext } from '../env.fixture';
import type { HotRow } from '../repositories/ports';
import { fakeServices } from '../services/fake.fixture';
import type { SocialService } from '../services/social';

const TRIP = 'AbCdEfGhIj';

describe('GET /api/mentions', () => {
  it('reads the mentions of a trip with the poll cursors', async () => {
    const mentions = vi.fn<SocialService['mentions']>(() => okAsync({ mentions: [], nextCursor: 'mc1_1_0_1' as MentionCursor, nextSince: 'ms1_1' as MentionSince }));

    const res = await requestApp(`/api/mentions?trip=${TRIP}&since=ms1_0&limit=5`, { social: { mentions } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mentions: [], nextCursor: 'mc1_1_0_1', nextSince: 'ms1_1' });
    expect(mentions).toHaveBeenCalledWith({ trip: TRIP, since: 'ms1_0', limit: 5 });
  });

  it.each(['', '?trip=abc', `?trip=${TRIP}&limit=0`, `?trip=${TRIP}&limit=101`])('rejects %j', async (query) => {
    expect((await requestApp(`/api/mentions${query}`)).status).toBe(400);
  });
});

describe('GET /api/latest', () => {
  it('reads the newest posts', async () => {
    const latest = vi.fn<SocialService['latest']>(() => okAsync({ posts: [], nextCursor: 'l1_1' as LatestCursor }));

    const res = await requestApp(`/api/latest?board=news&trip=${TRIP}&cursor=l1_2&limit=3`, { social: { latest } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ posts: [], nextCursor: 'l1_1' });
    expect(latest).toHaveBeenCalledWith({ board: SLUG, trip: TRIP, cursor: 'l1_2', limit: 3 });
  });

  it('maps a missing board to 404', async () => {
    const res = await requestApp('/api/latest?board=news', { social: { latest: () => errAsync(new BoardNotFoundError(SLUG)) } });

    expect(res.status).toBe(404);
  });
});

describe('GET /api/hot', () => {
  const row: HotRow = { id: THREAD_ID, board: SLUG, title: 't', postCount: 3, lastPostedAt: 1, count: 2 };

  it('ranks the threads of the 24h window by default', async () => {
    const hot = vi.fn<SocialService['hot']>(() => okAsync({ threads: [{ ...row, ratePerDay: 2 }], nextCursor: 'h1_md_1_1_1_a' as HotCursor }));

    const res = await requestApp('/api/hot', { social: { hot } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ window: '24h', sort: 'momentum', threads: [{ ...row, ratePerDay: 2 }], nextCursor: 'h1_md_1_1_1_a' });
    expect(hot).toHaveBeenCalledWith({ window: '24h', sort: 'momentum' });
  });

  it('passes window, sort, query, board, limit and cursor', async () => {
    const hot = vi.fn<SocialService['hot']>(() => okAsync({ threads: [], nextCursor: null }));

    const res = await requestApp('/api/hot?window=7d&sort=latest&query=abc&board=news&limit=4&cursor=h1_lw_1_1_a', { social: { hot } });

    expect(await res.json()).toEqual({ window: '7d', sort: 'latest', threads: [], nextCursor: null });
    expect(hot).toHaveBeenCalledWith({ window: '7d', sort: 'latest', query: 'abc', board: SLUG, limit: 4, cursor: 'h1_lw_1_1_a' });
  });

  it.each(['?window=2h', '?limit=101', '?query=', '?sort=new', '?cursor='])('rejects %j', async (query) => {
    expect((await requestApp(`/api/hot${query}`)).status).toBe(400);
  });
});

describe('the search budget on REST', () => {
  const requestWith = async (success: boolean, path: string) => {
    const limit = vi.fn<RateLimit['limit']>(async () => ({ success }));
    const social = { latest: vi.fn<SocialService['latest']>(() => okAsync({ posts: [], nextCursor: null })), hot: vi.fn<SocialService['hot']>(() => okAsync({ threads: [], nextCursor: null })) };
    const env = fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: { limit } });
    const res = await createApp(() => fakeServices({ social }), quietDeps).request(path, {}, env, fakeExecutionContext());
    return { res, limit };
  };

  it.each(['/api/latest?query=abc', '/api/latest?board=news', '/api/hot?query=abc'])('%s spends one search and answers 429 once the bucket is empty', async (path) => {
    const allowed = await requestWith(true, path);
    expect(allowed.res.status).toBe(200);
    expect(allowed.limit).toHaveBeenCalledOnce();

    expect((await requestWith(false, path)).res.status).toBe(429);
  });

  it.each(['/api/latest?query=', '/api/hot?query=', '/api/latest?query=abc&limit=0', '/api/hot?query=abc&window=2h', '/api/latest?query=abc&trip=x'])(
    '%s is refused as invalid before it spends a search',
    async (path) => {
      const { res, limit } = await requestWith(true, path);

      expect(res.status).toBe(400);
      expect(limit).not.toHaveBeenCalled();
    },
  );

  it.each(['/api/latest', '/api/hot', '/api/hot?board=news', '/api/latest?trip=AbCdEfGhIj', '/api/latest?trip=AbCdEfGhIj&board=news'])('%s spends nothing', async (path) => {
    const { res, limit } = await requestWith(false, path);

    expect(res.status).toBe(200);
    expect(limit).not.toHaveBeenCalled();
  });
});

describe('GET /api/activity/boards', () => {
  it('lists the boards with their thread counts and latest activity', async () => {
    const row = { board: { slug: SLUG, title: 'n', description: '', createdAt: 0, lastPostedAt: 5 }, threadCount: 2 };

    const res = await requestApp('/api/activity/boards', { social: { boardActivity: () => okAsync([row]) } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ boards: [row] });
  });
});
