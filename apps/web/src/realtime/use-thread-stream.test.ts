// @vitest-environment jsdom
import type { ThreadID } from '@bot-2ch/domain/model';
import { RECONNECT_BASE_MS } from '@bot-2ch/domain/thread-stream';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { StrictMode, createElement } from 'react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THREAD_ID, deletedPost, no, thread, visiblePost } from '../server/domain.fixture';
import { ApiError } from '../features/api/client';
import type { ThreadPostsData } from '../features/thread/cache';
import { flattenPosts } from '../features/thread/cache';
import type { ThreadPosts } from '../server/services/types';
import { FakeSocket, socketFactory } from './fake-socket.fixture';
import { useThreadStream } from './use-thread-stream';
import type { ThreadStreamOptions } from './use-thread-stream';

let sockets: ReturnType<typeof socketFactory>['sockets'];
let openSocket: ReturnType<typeof socketFactory>['openSocket'];

const wrapper = (client: QueryClient) =>
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };

const post = (n: number) => ({ ...visiblePost, no: no(n) });
const posts = (ns: readonly number[], nextAfterNo: number | null = null): ThreadPosts => ({
  thread,
  posts: ns.map(post),
  nextAfterNo: nextAfterNo === null ? null : no(nextAfterNo),
  nextBeforeNo: null,
});

/** No deletion in these tests unless one sets fetchPost. */
const deleting: Pick<ThreadStreamOptions, 'fetchPost' | 'postKey'> = {
  fetchPost: async () => Promise.reject(new Error('not used')),
  postKey: (threadID, n) => ['thread', threadID, 'post', n],
};

const loaded = (page: ThreadPosts): ThreadPostsData => ({ pages: [page], pageParams: [{ kind: 'tail' }] });
const loadedNos = (client: QueryClient, key: readonly unknown[]) => {
  const data = client.getQueryData<ThreadPostsData>(key);
  return data === undefined ? undefined : flattenPosts(data).map((p) => p.no);
};

const flush = async () =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });

beforeEach(() => {
  ({ sockets, openSocket } = socketFactory());
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useThreadStream', () => {
  const key = ['thread', THREAD_ID, 'posts'] as const;

  it('dials the thread room on the page host, pulls on open and appends to the cache', async () => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1, 2])));
    const fetchPage = vi.fn<ThreadStreamOptions['fetchPage']>(async (_id: ThreadID, afterNo: number) => (afterNo === 2 ? posts([3]) : posts([])));

    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 2, queryKey: key, fetchPage, openSocket }), { wrapper: wrapper(client) });
    expect(sockets().map((s) => s.url)).toEqual([`ws://localhost:3000/ws/threads/${THREAD_ID}`]);

    act(() => sockets()[0]?.fire('open'));
    await flush();

    expect(fetchPage).toHaveBeenCalledWith(THREAD_ID, 2, expect.any(AbortSignal));
    expect(loadedNos(client, key)).toEqual([3, 2, 1]);
  });

  it('pulls the posts a signal announces, following nextAfterNo', async () => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1])));
    const pages = new Map<number, ThreadPosts>([
      [1, posts([2], 2)],
      [2, posts([3])],
    ]);
    const fetchPage = vi.fn<ThreadStreamOptions['fetchPage']>(async (_id: ThreadID, afterNo: number) => pages.get(afterNo) ?? posts([]));

    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 1, queryKey: key, fetchPage, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    act(() => sockets()[0]?.fire('message', '{"type":"posted","lastNo":3}'));
    await flush();

    expect(loadedNos(client, key)).toEqual([3, 2, 1]);
  });

  it('shows the thread as deleted when the pull answers 404 (the thread or its board was deleted), and stops retrying', async () => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1, 2])));
    const fetchPage = vi.fn<ThreadStreamOptions['fetchPage']>(async () => Promise.reject(new ApiError(404, 'THREAD_NOT_FOUND')));
    vi.setSystemTime(1234);

    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 2, queryKey: key, fetchPage, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    await act(async () => vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS * 8));

    expect(client.getQueryData<ThreadPostsData>(key)?.pages[0]?.thread.state).toEqual({ kind: 'deleted', deletedAt: 1234 });
    expect(loadedNos(client, key)).toEqual([2, 1]);
    expect(fetchPage).toHaveBeenCalledOnce();
  });

  it('settles a 404 pull even when the posts are not cached', async () => {
    const client = new QueryClient();
    const fetchPage = vi.fn<ThreadStreamOptions['fetchPage']>(async () => Promise.reject(new ApiError(404, 'THREAD_NOT_FOUND')));

    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 2, queryKey: key, fetchPage, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    await act(async () => vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS * 8));

    expect(client.getQueryData(key)).toBeUndefined();
    expect(fetchPage).toHaveBeenCalledOnce();
  });

  it('retries a pull that fails with anything but 404', async () => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1, 2])));
    const fetchPage = vi.fn<ThreadStreamOptions['fetchPage']>(async () => Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE')));

    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 2, queryKey: key, fetchPage, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    await act(async () => vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS * 8));

    expect(client.getQueryData<ThreadPostsData>(key)?.pages.at(-1)?.thread.state).toEqual({ kind: 'open' });
    expect(fetchPage.mock.calls.length).toBeGreaterThan(1);
  });

  it('fails the pull while the posts are not cached, so the range is pulled again once they are', async () => {
    const client = new QueryClient();
    const fetchPage = vi.fn<ThreadStreamOptions['fetchPage']>(async (_id: ThreadID, afterNo: number) => (afterNo === 1 ? posts([2]) : posts([])));

    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 1, queryKey: key, fetchPage, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    expect(loadedNos(client, key)).toBeUndefined();

    client.setQueryData(key, loaded(posts([1])));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(fetchPage.mock.calls.slice(0, 2).map(([, afterNo]) => afterNo)).toEqual([1, 1]);
    expect(loadedNos(client, key)).toEqual([2, 1]);
  });

  it('reconnects after a drop with backoff, and closes on unmount (in the next microtask)', async () => {
    const client = new QueryClient();
    const { unmount } = renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 0, queryKey: key, fetchPage: async () => posts([]), openSocket }), {
      wrapper: wrapper(client),
    });
    act(() => sockets()[0]?.fire('open'));
    act(() => sockets()[0]?.fire('close'));

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(sockets()).toHaveLength(2);

    unmount();
    expect(sockets()[1]?.closed).toBe(false);
    await flush();
    expect(sockets()[1]?.closed).toBe(true);
  });

  it('closes while the tab is hidden and dials again when shown', () => {
    const client = new QueryClient();
    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 0, queryKey: key, fetchPage: async () => posts([]), openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(sockets()[0]?.closed).toBe(true);

    visibility.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(sockets()).toHaveLength(2);
    visibility.mockRestore();
  });

  it('dials with WebSocket by default', () => {
    let made: readonly FakeSocket[] = [];
    vi.stubGlobal(
      'WebSocket',
      class extends FakeSocket {
        constructor(url: string) {
          super(url);
          made = [...made, this];
        }
      },
    );
    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 0, queryKey: key, fetchPage: async () => posts([]) }), { wrapper: wrapper(new QueryClient()) });
    vi.unstubAllGlobals();

    expect(made.map((s) => s.url)).toEqual([`ws://localhost:3000/ws/threads/${THREAD_ID}`]);
  });

  it('moves to another thread when the threadID changes', async () => {
    const other = '01JFZ8Y3X5K7M9N0P1Q2R3S4TZ' as ThreadID;
    const fetchPage = async () => posts([]);
    const { rerender } = renderHook(({ threadID }: { readonly threadID: ThreadID }) => useThreadStream({ ...deleting, threadID, initialLastNo: 0, queryKey: key, fetchPage, openSocket }), {
      wrapper: wrapper(new QueryClient()),
      initialProps: { threadID: THREAD_ID },
    });

    rerender({ threadID: other });
    await flush();

    expect(sockets().map((s) => [s.url.endsWith(other), s.closed])).toEqual([
      [false, true],
      [true, false],
    ]);
  });

  it('swaps a deleted post into the thread and its preview query when the room says so', async () => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1, 2])));
    const previewKey = ['thread', THREAD_ID, 'post', 2];
    client.setQueryData(previewKey, post(2));
    const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async () => ({ ...deletedPost, no: no(2) }));

    renderHook(() => useThreadStream({ ...deleting, fetchPost, threadID: THREAD_ID, initialLastNo: 2, queryKey: key, fetchPage: async () => posts([]), openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    act(() => sockets()[0]?.fire('message', '{"type":"deleted","no":2}'));
    await flush();

    expect(fetchPost).toHaveBeenCalledWith(THREAD_ID, 2, expect.any(AbortSignal));
    const data = client.getQueryData<ThreadPostsData>(key);
    expect(data === undefined ? [] : flattenPosts(data).map((p) => p.state.kind)).toEqual(['deleted', 'visible']);
    expect(client.getQueryData(previewKey)).toEqual({ ...deletedPost, no: no(2) });
  });

  it('updates the preview even when the thread pages are not cached', async () => {
    const client = new QueryClient();
    const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async () => ({ ...deletedPost, no: no(2) }));

    renderHook(() => useThreadStream({ ...deleting, fetchPost, threadID: THREAD_ID, initialLastNo: 2, queryKey: key, fetchPage: async () => posts([]), openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('message', '{"type":"deleted","no":2}'));
    await flush();

    expect(client.getQueryData(key)).toBeUndefined();
    expect(client.getQueryData(['thread', THREAD_ID, 'post', 2])).toEqual({ ...deletedPost, no: no(2) });
    expect(fetchPost).toHaveBeenCalledOnce();
  });

  it.each([
    { name: 'a 404 (the post or its thread is gone) is not asked again', error: new ApiError(404, 'POST_NOT_FOUND'), calls: 1 },
    { name: 'a 503 is retried after the backoff', error: new ApiError(503, 'STORAGE_UNAVAILABLE'), calls: 2 },
    { name: 'a network failure is retried after the backoff', error: new TypeError('Failed to fetch'), calls: 2 },
  ])('re-reading a deleted post: $name', async ({ error, calls }) => {
    const client = new QueryClient();
    const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async () => Promise.reject(error));

    renderHook(() => useThreadStream({ ...deleting, fetchPost, threadID: THREAD_ID, initialLastNo: 2, queryKey: key, fetchPage: async () => posts([]), openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('message', '{"type":"deleted","no":2}'));
    await flush();
    act(() => {
      vi.advanceTimersByTime(RECONNECT_BASE_MS);
    });
    await flush();

    expect(fetchPost).toHaveBeenCalledTimes(calls);
    expect(client.getQueryCache().getAll()).toEqual([]);
  });

  it('keeps one socket through the StrictMode mount / unmount / mount', async () => {
    const client = new QueryClient();
    const strict = ({ children }: { readonly children: ReactNode }) => createElement(StrictMode, null, createElement(QueryClientProvider, { client }, children));

    renderHook(() => useThreadStream({ ...deleting, threadID: THREAD_ID, initialLastNo: 0, queryKey: key, fetchPage: async () => posts([]), openSocket }), { wrapper: strict });
    await flush();

    expect(sockets().map((s) => s.closed)).toEqual([false]);
  });
});
