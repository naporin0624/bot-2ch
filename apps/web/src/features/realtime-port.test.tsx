// @vitest-environment jsdom
import type { BoardSlug, ThreadID } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSocket } from '../realtime/fake-socket.fixture';
import { deletedPost, no, SLUG, THREAD_ID, thread, visiblePost } from '../server/domain.fixture';
import type { ThreadPosts } from '../server/services/types';
import { ApiClientProvider } from './api/api-context';
import { createApiClient } from './api/client';
import type { ApiClient } from './api/client';
import { postQueryKey, threadPostsQueryOptions } from './api/queries';
import { flattenPosts } from './thread/cache';
import { hotQueryOptions } from './api/social';
import type { HotParams } from './api/social';
import { useBoardRefresh, useBoardStream, useThreadStream } from './realtime-port';

const page = (ns: readonly number[]): ThreadPosts => ({ thread, posts: ns.map((n) => ({ ...visiblePost, no: no(n) })), nextAfterNo: null, nextBeforeNo: null });

/** The query client and the API client the hooks read; `api` is read on every render. */
const providers =
  (queryClient: QueryClient, api: () => ApiClient) =>
  ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={api()}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );

let sockets: readonly FakeSocket[] = [];

beforeEach(() => {
  sockets = [];
  vi.stubGlobal(
    'WebSocket',
    class extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets = [...sockets, this];
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flush = async () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });

describe('useThreadStream (the view seam over the real hook)', () => {
  it('appends a signalled post to the thread view query and keeps one socket while posts arrive', async () => {
    const requests: string[] = [];
    const api = createApiClient(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      requests.push(url);
      return Response.json(new URL(url, 'http://localhost').searchParams.get('after') === '2' ? page([3]) : page([]));
    });
    const queryClient = new QueryClient();
    const options = threadPostsQueryOptions(api, THREAD_ID);
    queryClient.setQueryData(options.queryKey, { pages: [page([1, 2])], pageParams: [{ kind: 'tail' }] });
    const wrapper = providers(queryClient, () => api);
    const lastNo = () => Math.max(...flattenPosts(queryClient.getQueryData(options.queryKey) ?? { pages: [], pageParams: [] }).map((p) => p.no));

    const { rerender } = renderHook(({ id }: { readonly id: ThreadID }) => useThreadStream(id, lastNo()), { wrapper, initialProps: { id: THREAD_ID } });
    act(() => sockets[0]?.fire('open'));
    await flush();
    act(() => sockets[0]?.fire('message', JSON.stringify({ type: 'posted', lastNo: 3 })));
    await flush();
    rerender({ id: THREAD_ID });

    const pulled = requests.map((url) => new URL(url, 'http://localhost')).find((url) => url.searchParams.get('after') === '2');
    expect(pulled?.pathname).toBe(`/api/threads/${THREAD_ID}/posts`);
    expect([...(pulled?.searchParams.keys() ?? [])].toSorted()).toEqual(['after', 'limit', 'max_chars']);
    expect(flattenPosts(queryClient.getQueryData(options.queryKey) ?? { pages: [], pageParams: [] }).map((p) => p.no)).toEqual([1, 2, 3]);
    expect(sockets).toHaveLength(1);
  });

  it('re-reads a post the room says was deleted and swaps it into the thread and its preview', async () => {
    const requests: string[] = [];
    const api = createApiClient(async (input) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
      requests.push(url.pathname);
      return url.pathname.endsWith('/posts/2') ? Response.json({ ...deletedPost, no: no(2) }) : Response.json(page([]));
    });
    const queryClient = new QueryClient();
    const options = threadPostsQueryOptions(api, THREAD_ID);
    queryClient.setQueryData(options.queryKey, { pages: [page([1, 2])], pageParams: [{ kind: 'tail' }] });
    const wrapper = providers(queryClient, () => api);

    renderHook(() => useThreadStream(THREAD_ID, 2), { wrapper });
    act(() => sockets[0]?.fire('message', JSON.stringify({ type: 'deleted', no: 2 })));
    await flush();

    expect(requests).toContain(`/api/threads/${THREAD_ID}/posts/2`);
    expect(flattenPosts(queryClient.getQueryData(options.queryKey) ?? { pages: [], pageParams: [] }).map((p) => p.state.kind)).toEqual(['visible', 'deleted']);
    expect(queryClient.getQueryData(postQueryKey(THREAD_ID, no(2)))).toEqual({ ...deletedPost, no: no(2) });
  });

  it('reads through the API client the page provides now', async () => {
    let calls: readonly string[] = [];
    const apiNamed = (name: string) =>
      createApiClient(async (input) => {
        const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
        calls = [...calls, `${name} ${url.pathname}`];
        return url.pathname.endsWith('/posts/1') ? Response.json({ ...deletedPost, no: no(1) }) : Response.json(page([]));
      });
    const first = apiNamed('first');
    const second = apiNamed('second');
    let current = first;
    const queryClient = new QueryClient();
    queryClient.setQueryData(threadPostsQueryOptions(first, THREAD_ID).queryKey, { pages: [page([1])], pageParams: [{ kind: 'tail' }] });
    const wrapper = providers(queryClient, () => current);

    const { rerender } = renderHook(() => useThreadStream(THREAD_ID, 1), { wrapper });
    current = second;
    rerender();
    await flush();
    act(() => sockets.at(-1)?.fire('open'));
    act(() => sockets.at(-1)?.fire('message', JSON.stringify({ type: 'deleted', no: 1 })));
    await flush();

    expect(calls).toEqual([`second /api/threads/${THREAD_ID}/posts`, `second /api/threads/${THREAD_ID}/posts/1`]);
  });

  it("starts over from the new thread's last no when the thread changes", async () => {
    const other = '01JFZ8Y3X5K7M9N0P1Q2R3S4TZ' as ThreadID;
    const afters: string[] = [];
    const api = createApiClient(async (input) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
      afters.push(`${url.pathname}?after=${url.searchParams.get('after') ?? ''}`);
      return Response.json(page(url.pathname.includes(other) ? [10] : []));
    });
    const queryClient = new QueryClient();
    for (const id of [THREAD_ID, other]) queryClient.setQueryData(threadPostsQueryOptions(api, id).queryKey, { pages: [page([1])], pageParams: [{ kind: 'tail' }] });
    const wrapper = providers(queryClient, () => api);

    const { rerender } = renderHook(({ id, last }: { readonly id: ThreadID; readonly last: number }) => useThreadStream(id, last), { wrapper, initialProps: { id: THREAD_ID, last: 7 } });
    rerender({ id: other, last: 9 });
    rerender({ id: other, last: 12 });
    act(() => sockets.at(-1)?.fire('open'));
    await flush();

    expect(sockets.map((s) => s.url.endsWith(other))).toEqual([false, true]);
    expect(afters).toEqual([`/api/threads/${other}/posts?after=9`]);
    const loaded = (id: ThreadID) => flattenPosts(queryClient.getQueryData(threadPostsQueryOptions(api, id).queryKey) ?? { pages: [], pageParams: [] }).map((p) => p.no);
    expect(loaded(other)).toEqual([1, 10]);
    expect(loaded(THREAD_ID)).toEqual([1]);
  });

  it('pulls the board it now shows after the board changes', async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
    const wrapper = ({ children }: { readonly children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const other = 'misc' as BoardSlug;

    const { rerender } = renderHook(({ board }: { readonly board: BoardSlug }) => useBoardStream(board, 'bump'), { wrapper, initialProps: { board: SLUG } });
    rerender({ board: other });
    act(() => sockets.at(-1)?.fire('open'));
    await flush();

    expect(invalidate.mock.calls.at(-2)).toEqual([{ queryKey: ['board', other], exact: true }]);
  });

  it('dials the board room of the list it shows and refetches that list and the board on open', async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
    const wrapper = ({ children }: { readonly children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;

    const { rerender } = renderHook(({ sort }: { readonly sort: 'bump' | 'new' }) => useBoardStream(SLUG, sort), { wrapper, initialProps: { sort: 'new' } });
    act(() => sockets[0]?.fire('open'));
    await flush();
    rerender({ sort: 'bump' });
    act(() => sockets[1]?.fire('open'));
    await flush();

    expect(sockets[0]?.url).toBe(`ws://localhost:3000/ws/boards/${SLUG}`);
    expect(invalidate.mock.calls).toEqual([
      [{ queryKey: ['board', SLUG], exact: true }],
      [{ queryKey: ['board', SLUG, 'threads', 'new'] }],
      [{ queryKey: ['board', SLUG], exact: true }],
      [{ queryKey: ['board', SLUG, 'threads', 'bump'] }],
    ]);
  });

  it('marks the board ranking it shows stale on each board frame', () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
    const api = createApiClient(async () => new Response('{}'));
    const params = { window: '1h', sort: 'latest', board: SLUG, limit: 50 } as const;

    const weekly = { ...params, window: '7d' } as const;
    const { rerender } = renderHook(({ shown }: { readonly shown: HotParams }) => useBoardRefresh(SLUG, shown), {
      wrapper: providers(queryClient, () => api),
      initialProps: { shown: params as HotParams },
    });
    act(() => sockets[0]?.fire('message', JSON.stringify({ type: 'threads', upserted: [thread], deleted: [] })));
    rerender({ shown: weekly });
    act(() => sockets.at(-1)?.fire('message', JSON.stringify({ type: 'threads', upserted: [thread], deleted: [] })));

    expect(sockets[0]?.url).toBe(`ws://localhost:3000/ws/boards/${SLUG}`);
    expect(invalidate.mock.calls).toEqual([[{ queryKey: hotQueryOptions(api, params).queryKey }], [{ queryKey: hotQueryOptions(api, { ...params, window: '7d' }).queryKey }]]);
  });
});
