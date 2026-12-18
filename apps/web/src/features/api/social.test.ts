import type { MentionSince } from '@bot-2ch/domain/mention-feed';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { SLUG } from '../../server/domain.fixture';
import { ApiError, type ApiFetch, createApiClient } from './client';
import { boardActivityQueryOptions, HOT_REFRESH_MS, hotQueryOptions, tripMentionsQueryOptions, tripPostsQueryOptions } from './social';

const TRIP = 'AbCdEfGhIj';

const urlText = (input: RequestInfo | URL | undefined): string => (input instanceof Request ? input.url : String(input instanceof URL ? input.href : input));

const setup = (body: unknown, status = 200) => {
  const fetch = vi.fn<ApiFetch>(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  return { client: createApiClient(fetch), urls: () => fetch.mock.calls.map(([input]) => urlText(input)), queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) };
};

describe('hot threads', () => {
  it('keys on every filter, asks the API once per key and refreshes an unqueried ranking every minute', async () => {
    const body = { window: '24h', sort: 'latest', threads: [], nextCursor: null };
    const { client, urls, queryClient } = setup(body);
    const options = hotQueryOptions(client, { window: '1h', sort: 'latest', query: 'abc', board: SLUG, limit: 5 });

    expect(options.queryKey).toEqual(['hot', '1h', 'latest', 'abc', SLUG, 5]);
    expect(hotQueryOptions(client, { window: '1h', sort: 'momentum' }).refetchInterval).toBe(HOT_REFRESH_MS);
    expect(HOT_REFRESH_MS).toBe(60_000);
    expect(await queryClient.fetchQuery(options)).toEqual(body);
    expect(hotQueryOptions(client, { window: '24h', sort: 'momentum' }).queryKey).toEqual(['hot', '24h', 'momentum', null, null, null]);
    await queryClient.fetchQuery(hotQueryOptions(client, { window: '24h', sort: 'momentum' }));
    expect(urls()).toEqual(['/api/hot?window=1h&sort=latest&query=abc&board=news&limit=5', '/api/hot?window=24h&sort=momentum']);
  });

  it.each<[string, { readonly window: '24h'; readonly sort: 'momentum'; readonly query?: string }, Record<string, unknown>]>([
    [
      'a title query: fetched only when asked for, since each fetch spends a search',
      { window: '24h', sort: 'momentum', query: 'abc' },
      { refetchInterval: false, staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false, refetchOnMount: false },
    ],
    [
      'no title query: the timer and the defaults',
      { window: '24h', sort: 'momentum' },
      { refetchInterval: HOT_REFRESH_MS, staleTime: undefined, refetchOnWindowFocus: undefined, refetchOnMount: undefined },
    ],
  ])('refreshes %s', (_name, params, expected) => {
    const { client } = setup({});
    const options = hotQueryOptions(client, params);

    expect({ refetchInterval: options.refetchInterval, staleTime: options.staleTime, refetchOnWindowFocus: options.refetchOnWindowFocus, refetchOnMount: options.refetchOnMount }).toEqual(expected);
  });

  it('throws an ApiError on a failed answer', async () => {
    const { client, queryClient } = setup({ error: 'RATE_LIMITED' }, 429);

    await expect(queryClient.fetchQuery(hotQueryOptions(client, { window: '24h', sort: 'momentum' }))).rejects.toEqual(new ApiError(429, 'RATE_LIMITED'));
  });
});

describe('board activity', () => {
  it('loads the board rows', async () => {
    const body = { boards: [] };
    const { client, urls, queryClient } = setup(body);

    expect(boardActivityQueryOptions(client).queryKey).toEqual(['activity', 'boards']);
    expect(await queryClient.fetchQuery(boardActivityQueryOptions(client))).toEqual([]);
    expect(urls()).toEqual(['/api/activity/boards']);
  });

  it('throws an ApiError on a failed answer', async () => {
    const { client, queryClient } = setup({ error: 'STORAGE_UNAVAILABLE' }, 503);

    await expect(queryClient.fetchQuery(boardActivityQueryOptions(client))).rejects.toEqual(new ApiError(503, 'STORAGE_UNAVAILABLE'));
  });
});

describe('a trip page', () => {
  it('pages the trip posts by cursor', async () => {
    const { client, urls, queryClient } = setup({ posts: [], nextCursor: 'l1_5' });
    const options = tripPostsQueryOptions(client, TRIP);

    expect(options.queryKey).toEqual(['trip', TRIP, 'posts']);
    const data = await queryClient.fetchInfiniteQuery(options);
    expect(options.getNextPageParam(data.pages[0] ?? { posts: [], nextCursor: null }, data.pages, undefined, [undefined])).toBe('l1_5');
    expect(options.getNextPageParam({ posts: [], nextCursor: null }, [], undefined, [undefined])).toBeUndefined();
    await queryClient.fetchInfiniteQuery({ ...options, queryKey: ['trip', 'again', 'posts'] as const, initialPageParam: 'l1_5' });
    expect(urls()).toEqual([`/api/latest?trip=${TRIP}`, `/api/latest?trip=${TRIP}&cursor=l1_5`]);
  });

  it('pages the mentions of the trip by cursor', async () => {
    const { client, urls, queryClient } = setup({ mentions: [], nextCursor: 'mc1_1_0_2', nextSince: 'ms1_2' });
    const options = tripMentionsQueryOptions(client, TRIP);

    expect(options.queryKey).toEqual(['trip', TRIP, 'mentions']);
    const data = await queryClient.fetchInfiniteQuery(options);
    const empty = { mentions: [], nextCursor: null, nextSince: 'ms1_0' as MentionSince };
    expect(options.getNextPageParam(data.pages[0] ?? empty, data.pages, undefined, [undefined])).toBe('mc1_1_0_2');
    expect(options.getNextPageParam(empty, [], undefined, [undefined])).toBeUndefined();
    await queryClient.fetchInfiniteQuery({ ...options, queryKey: ['trip', 'again', 'mentions'] as const, initialPageParam: 'mc1_1_0_2' });
    expect(urls()).toEqual([`/api/mentions?trip=${TRIP}`, `/api/mentions?trip=${TRIP}&cursor=mc1_1_0_2`]);
  });

  it('throws an ApiError on a failed answer', async () => {
    const { client, queryClient } = setup({ error: 'VALIDATION_FAILED' }, 400);

    await expect(queryClient.fetchInfiniteQuery(tripPostsQueryOptions(client, TRIP))).rejects.toEqual(new ApiError(400, 'VALIDATION_FAILED'));
    await expect(queryClient.fetchInfiniteQuery(tripMentionsQueryOptions(client, TRIP))).rejects.toEqual(new ApiError(400, 'VALIDATION_FAILED'));
  });
});
