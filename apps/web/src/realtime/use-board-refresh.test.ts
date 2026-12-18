// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { thread } from '../server/domain.fixture';
import { socketFactory } from './fake-socket.fixture';
import { useBoardRefresh } from './use-board-refresh';

let sockets: ReturnType<typeof socketFactory>['sockets'];
let openSocket: ReturnType<typeof socketFactory>['openSocket'];

const wrapper = (client: QueryClient) =>
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };

beforeEach(() => {
  ({ sockets, openSocket } = socketFactory());
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useBoardRefresh', () => {
  const key = ['hot', '24h', null, 'news', 50] as const;

  it('follows the board room and marks the list stale on each frame (signal + pull)', () => {
    const client = new QueryClient();
    client.setQueryData(key, { window: '24h', threads: [] });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    renderHook(() => useBoardRefresh({ board: thread.board, queryKey: key, openSocket }), { wrapper: wrapper(client) });
    expect(sockets()[0]?.url).toBe('ws://localhost:3000/ws/boards/news');
    act(() => sockets()[0]?.fire('message', JSON.stringify({ type: 'threads', upserted: [thread], deleted: [] })));

    expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('closes the socket when unmounted', async () => {
    const client = new QueryClient();
    const { unmount } = renderHook(() => useBoardRefresh({ board: thread.board, queryKey: key, openSocket }), { wrapper: wrapper(client) });

    unmount();
    await act(async () => {
      await Promise.resolve();
    });

    expect(sockets()[0]?.closed).toBe(true);
  });
});
