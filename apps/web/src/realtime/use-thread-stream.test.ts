// @vitest-environment jsdom
import type { Post, QuestionLinks, ThreadID } from '@bot-2ch/domain/model';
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
import { REREAD_BURST, REREAD_EVERY_MS } from './reread-pace';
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
    expect(loadedNos(client, key)).toEqual([1, 2, 3]);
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

    expect(loadedNos(client, key)).toEqual([1, 2, 3]);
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
    expect(loadedNos(client, key)).toEqual([1, 2]);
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

  it.each([new ApiError(503, 'STORAGE_UNAVAILABLE'), new ApiError(429, 'RATE_LIMITED', 0)])('retries a pull that fails with anything but 404: %s', async (error) => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1, 2])));
    const fetchPage = vi.fn<ThreadStreamOptions['fetchPage']>(async () => Promise.reject(error));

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
    expect(loadedNos(client, key)).toEqual([1, 2]);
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
    expect(data === undefined ? [] : flattenPosts(data).map((p) => p.state.kind)).toEqual(['visible', 'deleted']);
    expect(client.getQueryData(previewKey)).toEqual({ ...deletedPost, no: no(2) });
  });

  it('keeps a post deleted that was read as deleted while the pull that carries it was still on its way', async () => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1])));
    let answer: (page: ThreadPosts) => void = () => undefined;
    const late = new Promise<ThreadPosts>((resolve) => {
      answer = resolve;
    });
    const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async () => ({ ...deletedPost, no: no(2) }));

    renderHook(() => useThreadStream({ ...deleting, fetchPost, threadID: THREAD_ID, initialLastNo: 1, queryKey: key, fetchPage: async () => late, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    act(() => sockets()[0]?.fire('message', '{"type":"deleted","no":2}'));
    await flush();
    answer(posts([2, 3]));
    await flush();

    const data = client.getQueryData<ThreadPostsData>(key);
    expect(data === undefined ? [] : flattenPosts(data).map((p) => [p.no, p.state.kind])).toEqual([
      [1, 'visible'],
      [2, 'deleted'],
      [3, 'visible'],
    ]);
  });

  it('keeps the deletion when a preview read from before it answers last', async () => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1])));
    const previewKey = ['thread', THREAD_ID, 'post', 2];
    let answer: (value: Post) => void = () => undefined;
    const preview = client.fetchQuery({ queryKey: previewKey, queryFn: async () => new Promise<Post>((resolve) => (answer = resolve)) });
    const settled = Promise.allSettled([preview]);
    let answerOther: (value: Post) => void = () => undefined;
    const other = client.fetchQuery({ queryKey: ['thread', THREAD_ID, 'post', 3], queryFn: async () => new Promise<Post>((resolve) => (answerOther = resolve)) });
    const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async () => ({ ...deletedPost, no: no(2) }));

    renderHook(() => useThreadStream({ ...deleting, fetchPost, threadID: THREAD_ID, initialLastNo: 1, queryKey: key, fetchPage: async () => posts([]), openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    act(() => sockets()[0]?.fire('message', '{"type":"deleted","no":2}'));
    await flush();
    answer(post(2));
    answerOther(post(3));
    await flush();
    await settled;

    expect(client.getQueryData(previewKey)).toEqual({ ...deletedPost, no: no(2) });
    await expect(other).resolves.toEqual(post(3));
  });

  it('asks for nothing while the server refuses reads, then catches up', async () => {
    const client = new QueryClient();
    client.setQueryData(key, loaded(posts([1])));
    const refusal = new ApiError(429, 'RATE_LIMITED', 60);
    const fetchPage = vi.fn<ThreadStreamOptions['fetchPage']>(async () => posts([2]));
    fetchPage.mockImplementationOnce(async () => Promise.reject(refusal));
    const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async () => ({ ...deletedPost, no: no(1) }));

    renderHook(() => useThreadStream({ ...deleting, fetchPost, threadID: THREAD_ID, initialLastNo: 1, queryKey: key, fetchPage, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    act(() => sockets()[0]?.fire('message', '{"type":"deleted","no":1}'));
    await act(async () => vi.advanceTimersByTimeAsync(59_000));
    expect(fetchPage).toHaveBeenCalledOnce();
    expect(fetchPost).not.toHaveBeenCalled();

    // The next try is at most one backoff (30 s) or one periodic pull (45 s) after the wait.
    await act(async () => vi.advanceTimersByTimeAsync(46_000));
    expect(loadedNos(client, key)).toEqual([1, 2]);
    expect(fetchPost).toHaveBeenCalledOnce();
  });

  describe('question links of the loaded posts', () => {
    const ref = (n: number) => ({ threadID: THREAD_ID, no: no(n), board: thread.board, title: thread.title });
    const linked = (n: number, links: QuestionLinks): Post => ({ ...visiblePost, no: no(n), state: { ...visiblePost.state, ...links } as Post['state'] });
    const page = (...items: readonly Post[]): ThreadPosts => ({ thread, posts: items, nextAfterNo: null, nextBeforeNo: null });
    const open = linked(1, { question: { kind: 'open' } });
    const answered = linked(1, { question: { kind: 'answered', answeredBy: [ref(2)] } });
    const answer = linked(2, { answers: [ref(1)] });
    const watch = (client: QueryClient, fetchPost: ThreadStreamOptions['fetchPost'], fetchPage: ThreadStreamOptions['fetchPage'] = async () => page()) =>
      renderHook(() => useThreadStream({ ...deleting, fetchPost, threadID: THREAD_ID, initialLastNo: 1, queryKey: key, fetchPage, openSocket }), { wrapper: wrapper(client) });
    const shown = (client: QueryClient) => client.getQueryData<ThreadPostsData>(key)?.pages[0]?.posts;

    it('are read again when the answer arrives', async () => {
      const client = new QueryClient();
      client.setQueryData(key, loaded(page(open)));
      const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async () => answered);

      watch(client, fetchPost, async (_id, afterNo) => (afterNo === 1 ? page(answer) : page()));
      act(() => sockets()[0]?.fire('open'));
      await flush();

      expect(shown(client)).toEqual([answered, answer]);
      expect(fetchPost).toHaveBeenCalledExactlyOnceWith(THREAD_ID, 1, expect.any(AbortSignal));
    });

    it('are read again when the answer is deleted', async () => {
      const client = new QueryClient();
      client.setQueryData(key, loaded(page(answered, answer)));
      const gone: Post = { ...deletedPost, no: no(2) };
      const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async (_id, n) => (n === 2 ? gone : open));

      watch(client, fetchPost);
      act(() => sockets()[0]?.fire('message', '{"type":"deleted","no":2}'));
      await flush();
      await flush();

      expect(shown(client)).toEqual([open, gone]);
      expect(fetchPost.mock.calls.map(([, n]) => n)).toEqual([2, 1]);
    });

    it('are read a few at a time when many change at once', async () => {
      const client = new QueryClient();
      const questions = Array.from({ length: REREAD_BURST + 3 }, (_, index) => linked(index + 1, { question: { kind: 'open' } }));
      client.setQueryData(key, loaded(page(...questions)));
      const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async (_id, n) => linked(n, { question: { kind: 'answered', answeredBy: [ref(50)] } }));
      const many = linked(50, { answers: questions.map((question) => ref(question.no)) });

      watch(client, fetchPost, async (_id, afterNo) => (afterNo === 1 ? page(many) : page()));
      act(() => sockets()[0]?.fire('open'));
      await flush();
      expect(fetchPost).toHaveBeenCalledTimes(REREAD_BURST);

      await act(async () => vi.advanceTimersByTimeAsync(3 * REREAD_EVERY_MS));
      expect(fetchPost).toHaveBeenCalledTimes(questions.length);
      expect(shown(client)?.filter(({ state }) => state.kind === 'visible' && state.question?.kind === 'open')).toEqual([]);
    });

    it('are not read any more once the page is left', async () => {
      // Without the cache's own timers: only the stream's are counted below.
      const client = new QueryClient({ defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } } });
      const questions = Array.from({ length: 40 }, (_, index) => linked(index + 1, { question: { kind: 'open' } }));
      client.setQueryData(key, loaded(page(...questions)));
      const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async (_id, n) => linked(n, { question: { kind: 'answered', answeredBy: [ref(50)] } }));
      const many = linked(50, { answers: questions.map((question) => ref(question.no)) });

      const { unmount } = watch(client, fetchPost, async (_id, afterNo) => (afterNo === 1 ? page(many) : page()));
      act(() => sockets()[0]?.fire('open'));
      await flush();
      unmount();
      await flush();

      expect(vi.getTimerCount()).toBe(0);
      await act(async () => vi.advanceTimersByTimeAsync(60 * REREAD_EVERY_MS));
      expect(fetchPost).toHaveBeenCalledTimes(REREAD_BURST);
    });

    it('are not read when the page is left in the very moment of their turn', async () => {
      const client = new QueryClient();
      const questions = Array.from({ length: REREAD_BURST + 1 }, (_, index) => linked(index + 1, { question: { kind: 'open' } }));
      client.setQueryData(key, loaded(page(...questions)));
      const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>(async (_id, n) => linked(n, { question: { kind: 'answered', answeredBy: [ref(50)] } }));
      const many = linked(50, { answers: questions.map((question) => ref(question.no)) });
      const { unmount } = watch(client, fetchPost, async (_id, afterNo) => (afterNo === 1 ? page(many) : page()));
      act(() => sockets()[0]?.fire('open'));
      await flush();

      vi.advanceTimersByTime(REREAD_EVERY_MS);
      unmount();
      await flush();

      expect(fetchPost).toHaveBeenCalledTimes(REREAD_BURST);
    });

    it('do not hold up the stream when their read fails, and are tried again', async () => {
      const client = new QueryClient();
      client.setQueryData(key, loaded(page(open)));
      const fetchPost = vi.fn<ThreadStreamOptions['fetchPost']>().mockRejectedValueOnce(new ApiError(503, 'STORAGE_UNAVAILABLE')).mockResolvedValue(answered);
      const pages = new Map([
        [1, page(answer)],
        [2, page(post(3))],
      ]);

      watch(client, fetchPost, async (_id, afterNo) => pages.get(afterNo) ?? page());
      act(() => sockets()[0]?.fire('open'));
      await flush();
      expect(shown(client)).toEqual([open, answer]);

      act(() => sockets()[0]?.fire('message', '{"type":"posted","lastNo":3}'));
      await flush();
      expect(loadedNos(client, key)).toEqual([1, 2, 3]);

      await act(async () => vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS));
      expect(shown(client)).toEqual([answered, answer, post(3)]);
    });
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
