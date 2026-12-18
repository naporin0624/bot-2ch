// @vitest-environment jsdom
import type { ThreadID } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSocket } from '../realtime/fake-socket.fixture';
import { no, THREAD_ID, thread, visiblePost } from '../server/domain.fixture';
import type { ThreadPosts } from '../server/services/types';
import { ApiClientProvider } from './api/api-context';
import { createApiClient } from './api/client';
import { threadPostsQueryOptions } from './api/queries';
import { flattenPosts } from './thread/cache';
import { useThreadStream } from './realtime-port';

const page = (ns: readonly number[]): ThreadPosts => ({ thread, posts: ns.map((n) => ({ ...visiblePost, no: no(n) })), nextAfterNo: null });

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
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={api}>{children}</ApiClientProvider>
      </QueryClientProvider>
    );
    const lastNo = () => Math.max(...flattenPosts(queryClient.getQueryData(options.queryKey) ?? { pages: [], pageParams: [] }).map((p) => p.no));

    const { rerender } = renderHook(({ id }: { readonly id: ThreadID }) => useThreadStream(id, lastNo()), { wrapper, initialProps: { id: THREAD_ID } });
    act(() => sockets[0]?.fire('open'));
    await flush();
    act(() => sockets[0]?.fire('message', JSON.stringify({ type: 'posted', lastNo: 3 })));
    await flush();
    rerender({ id: THREAD_ID });

    expect(requests.some((url) => url.includes(`/api/threads/${THREAD_ID}/posts`) && url.includes('after=2'))).toBe(true);
    expect(flattenPosts(queryClient.getQueryData(options.queryKey) ?? { pages: [], pageParams: [] }).map((p) => p.no)).toEqual([1, 2, 3]);
    expect(sockets).toHaveLength(1);
  });
});
