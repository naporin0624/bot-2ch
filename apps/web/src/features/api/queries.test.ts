import type { PageCursor, PostNo } from '@bot-2ch/domain/model';
import { PERIODIC_PULL_MS } from '@bot-2ch/domain/thread-stream';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { SLUG, THREAD_ID, board, thread, visiblePost } from '../../server/domain.fixture';
import { ApiError, type ApiFetch, createApiClient } from './client';
import {
  boardQueryKey,
  boardQueryOptions,
  boardsQueryOptions,
  retryUnlessNotFound,
  viewerQueryOptions,
  postQueryOptions,
  searchQueryOptions,
  threadListQueryOptions,
  threadPostsQueryOptions,
} from './queries';

const urlText = (input: RequestInfo | URL | undefined): string => (input instanceof Request ? input.url : String(input instanceof URL ? input.href : input));

const setup = (body: unknown) => {
  const fetch = vi.fn<ApiFetch>(async () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
  return { client: createApiClient(fetch), urls: () => fetch.mock.calls.map(([input]) => urlText(input)), queryClient: new QueryClient() };
};

describe('retryUnlessNotFound', () => {
  it.each<[string, boolean, number, Error, boolean]>([
    ['a 404 at once', false, 0, new ApiError(404, 'BOARD_NOT_FOUND'), false],
    ['a 503 the first time', false, 0, new ApiError(503, 'STORAGE_UNAVAILABLE'), true],
    ['a network failure the third time', false, 2, new TypeError('offline'), true],
    ['anything after three retries', false, 3, new ApiError(503, 'STORAGE_UNAVAILABLE'), false],
    ['a 503 during SSR: the server keeps its default of no retry', true, 0, new ApiError(503, 'STORAGE_UNAVAILABLE'), false],
    ['a network failure during SSR', true, 0, new TypeError('offline'), false],
  ])('%s', (_name, onServer, failureCount, error, expected) => {
    expect(retryUnlessNotFound(onServer)(failureCount, error)).toBe(expected);
  });

  it('gives up on a 503 at the first failure during SSR (this suite runs in node, as the Worker does)', async () => {
    const fetch = vi.fn<ApiFetch>(async () => new Response(JSON.stringify({ error: 'STORAGE_UNAVAILABLE' }), { status: 503, headers: { 'content-type': 'application/json' } }));
    const options = boardQueryOptions(createApiClient(fetch), SLUG);

    expect(options.queryKey).toEqual(boardQueryKey(SLUG));
    await expect(new QueryClient().fetchQuery(options)).rejects.toBeInstanceOf(ApiError);
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe('query options', () => {
  it('load boards and a board', async () => {
    const page = { items: [board], nextCursor: null };
    const { client, urls, queryClient } = setup(page);
    expect(boardsQueryOptions(client).queryKey).toEqual(['boards']);
    expect(boardsQueryOptions(client).refetchInterval).toBe(PERIODIC_PULL_MS);
    expect(await queryClient.fetchQuery(boardsQueryOptions(client))).toEqual(page);
    expect(boardQueryOptions(client, SLUG).queryKey).toEqual(['board', SLUG]);
    await queryClient.fetchQuery(boardQueryOptions(client, SLUG));
    expect(urls()).toEqual(['/api/boards', '/api/boards/news']);
  });

  it('load the viewer', async () => {
    const { client, urls, queryClient } = setup({ admin: false });
    expect(viewerQueryOptions(client).queryKey).toEqual(['viewer']);
    expect(await queryClient.fetchQuery(viewerQueryOptions(client))).toEqual({ admin: false });
    expect(urls()).toEqual(['/api/viewer']);
  });

  it('page thread lists by cursor', async () => {
    const { client, urls, queryClient } = setup({ items: [thread], nextCursor: 'c1' });
    const options = threadListQueryOptions(client, SLUG, 'bump');
    expect(options.queryKey).toEqual(['board', SLUG, 'threads', 'bump']);
    const data = await queryClient.fetchInfiniteQuery(options);
    expect(options.getNextPageParam(data.pages[0] ?? { items: [], nextCursor: null }, data.pages, undefined, [undefined])).toBe('c1');
    expect(options.getNextPageParam({ items: [], nextCursor: null }, [], undefined, [undefined])).toBeUndefined();
    await queryClient.fetchInfiniteQuery({ ...options, queryKey: threadListKeyFor('x'), initialPageParam: 'c9' as PageCursor });
    expect(urls()).toEqual(['/api/boards/news/threads?sort=bump', '/api/boards/news/threads?sort=bump&cursor=c9']);
  });

  it('read a thread newest first from the tail, older pages as next pages', async () => {
    const page = { thread, posts: [{ ...visiblePost, no: 51 as PostNo }], nextAfterNo: null, nextBeforeNo: null };
    const { client, urls, queryClient } = setup(page);
    const options = threadPostsQueryOptions(client, THREAD_ID);
    expect(options.queryKey).toEqual(['thread', THREAD_ID, 'posts']);
    expect(options.staleTime).toBe(Number.POSITIVE_INFINITY);
    await queryClient.fetchInfiniteQuery(options);
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&tail=1&order=desc`]);
    expect(options.getNextPageParam(page, [page], { kind: 'tail' }, [{ kind: 'tail' }])).toEqual({ kind: 'before', before: 51 });
    expect(options.getPreviousPageParam).toBeUndefined();
  });

  it('load one post and search results', async () => {
    const { client, urls, queryClient } = setup({ hits: [] });
    expect(postQueryOptions(client, THREAD_ID, 3 as PostNo).queryKey).toEqual(['thread', THREAD_ID, 'post', 3]);
    expect(searchQueryOptions(client, 'q').queryKey).toEqual(['search', 'q', null]);
    expect(searchQueryOptions(client, 'q', SLUG).queryKey).toEqual(['search', 'q', SLUG]);
    expect(await queryClient.fetchQuery(searchQueryOptions(client, 'q', SLUG))).toEqual([]);
    await queryClient.fetchQuery(postQueryOptions(client, THREAD_ID, 3 as PostNo));
    expect(urls()).toEqual(['/api/search?q=q&board=news', `/api/threads/${THREAD_ID}/posts/3`]);
  });
});

const threadListKeyFor = (suffix: string) => ['board', SLUG, 'threads', 'bump', suffix] as unknown as ReturnType<typeof threadListQueryOptions>['queryKey'];
