import type { PageCursor, PostNo } from '@bot-2ch/domain/model';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { SLUG, THREAD_ID, board, thread, visiblePost } from '../../server/domain.fixture';
import { type ApiFetch, createApiClient } from './client';
import { boardQueryOptions, boardsQueryOptions, postQueryOptions, searchQueryOptions, threadListQueryOptions, threadPostsQueryOptions } from './queries';

const urlText = (input: RequestInfo | URL | undefined): string => (input instanceof Request ? input.url : String(input instanceof URL ? input.href : input));

const setup = (body: unknown) => {
  const fetch = vi.fn<ApiFetch>(async () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
  return { client: createApiClient(fetch), urls: () => fetch.mock.calls.map(([input]) => urlText(input)), queryClient: new QueryClient() };
};

describe('query options', () => {
  it('load boards and a board', async () => {
    const page = { items: [board], nextCursor: null };
    const { client, urls, queryClient } = setup(page);
    expect(boardsQueryOptions(client).queryKey).toEqual(['boards']);
    expect(await queryClient.fetchQuery(boardsQueryOptions(client))).toEqual(page);
    expect(boardQueryOptions(client, SLUG).queryKey).toEqual(['board', SLUG]);
    await queryClient.fetchQuery(boardQueryOptions(client, SLUG));
    expect(urls()).toEqual(['/api/boards', '/api/boards/news']);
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

  it('reads a thread from >>1 into one cache entry the range reads and the stream add to', async () => {
    const page = { thread, posts: [{ ...visiblePost, no: 1 as PostNo }], nextAfterNo: 1, nextBeforeNo: null };
    const { client, urls, queryClient } = setup(page);
    const options = threadPostsQueryOptions(client, THREAD_ID);
    expect(options.queryKey).toEqual(['thread', THREAD_ID, 'posts']);
    expect(options.staleTime).toBe(Number.POSITIVE_INFINITY);
    expect(await queryClient.fetchQuery(options)).toEqual({ pages: [page], pageParams: [{ kind: 'head' }] });
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000`]);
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
