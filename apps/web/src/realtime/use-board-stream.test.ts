// @vitest-environment jsdom
import type { Page, PageCursor, Thread, ThreadID } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThreadListData } from '../features/board/cache';
import { thread } from '../server/domain.fixture';
import { FakeSocket, socketFactory } from './fake-socket.fixture';
import { useBoardStream } from './use-board-stream';

let sockets: ReturnType<typeof socketFactory>['sockets'];
let openSocket: ReturnType<typeof socketFactory>['openSocket'];

const wrapper = (client: QueryClient) =>
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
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

describe('useBoardStream', () => {
  const key = ['board', 'news', 'threads', 'bump'] as const;
  const boardKey = ['board', 'news'] as const;
  const id = (c: string) => `01JFZ8Y3X5K7M9N0P1Q2R3S4T${c}` as ThreadID;
  const row = (c: string, bumped: number, count = 1): Thread => ({ ...thread, id: id(c), lastPostedAt: bumped, postCount: count });
  const page = (items: readonly Thread[]): Page<Thread> => ({ items, nextCursor: null as PageCursor | null });
  const list = (items: readonly Thread[]): ThreadListData => ({ pages: [page(items)], pageParams: [undefined] });
  const ids = (client: QueryClient) => client.getQueryData<ThreadListData>(key)?.pages.flatMap((p) => p.items.map((t) => t.id));

  it('writes board frames into the cached list and re-sorts it', () => {
    const client = new QueryClient();
    client.setQueryData(key, list([row('A', 30), row('B', 20)]));

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    expect(sockets()[0]?.url).toBe('ws://localhost:3000/ws/boards/news');
    act(() => sockets()[0]?.fire('message', JSON.stringify({ type: 'threads', upserted: [row('B', 40, 2)], deleted: [] })));

    expect(ids(client)).toEqual([id('B'), id('A')]);
  });

  it('settles a stray deletion notice (there is no post to re-read) and keeps applying frames', async () => {
    const client = new QueryClient();
    client.setQueryData(key, list([row('A', 30), row('B', 20)]));

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('message', '{"type":"deleted","no":2}'));
    await flush();
    act(() => sockets()[0]?.fire('message', JSON.stringify({ type: 'threads', upserted: [row('B', 40, 2)], deleted: [] })));

    expect(ids(client)).toEqual([id('B'), id('A')]);
  });

  it('pulls the board again on a boardDeleted frame, leaving the list as it is', () => {
    const client = new QueryClient();
    client.setQueryData(key, list([row('A', 30)]));
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise<void>(() => undefined));

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('message', '{"type":"boardDeleted"}'));

    expect(invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: boardKey, exact: true });
    expect(ids(client)).toEqual([id('A')]);
  });

  it('pulls the board as well as the list when the socket opens, so a missed boardDeleted is caught', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();

    expect(invalidate.mock.calls).toEqual([[{ queryKey: boardKey, exact: true }], [{ queryKey: key }]]);
  });

  it('refetches the list only after the board refetch lands, and keeps that pull in flight', async () => {
    const client = new QueryClient();
    let boardRefetches = 0;
    let listRefetches = 0;
    vi.spyOn(client, 'invalidateQueries').mockImplementation(async (filters) => {
      if (filters?.queryKey !== boardKey) {
        listRefetches += 1;
        return undefined;
      }
      boardRefetches += 1;
      return new Promise<void>(() => undefined);
    });

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await flush();

    expect([boardRefetches, listRefetches]).toEqual([1, 0]);
  });

  it('refetches the list when the socket opens', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
  });

  it('puts frames that arrived during a refetch back on top of its result', async () => {
    const client = new QueryClient();
    client.setQueryData(key, list([row('A', 30), row('B', 20)]));
    let land: () => void = () => undefined;
    vi.spyOn(client, 'invalidateQueries').mockImplementation(async (filters) =>
      filters?.queryKey === boardKey
        ? undefined
        : new Promise<void>((resolve) => {
            land = () => {
              // The refetch read D1 before B was bumped, and lands after B's frame.
              client.setQueryData(key, list([row('A', 30), row('B', 20)]));
              resolve();
            };
          }),
    );

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    act(() => sockets()[0]?.fire('message', JSON.stringify({ type: 'threads', upserted: [row('B', 40, 2)], deleted: [] })));
    await act(async () => {
      land();
      await Promise.resolve();
    });
    await flush();

    expect(ids(client)).toEqual([id('B'), id('A')]);
  });

  it('keeps one refetch in flight: an online event while it runs only marks a follow-up', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise<void>(() => undefined));

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await flush();

    expect(invalidate).toHaveBeenCalledOnce();
  });

  it('settles after one refetch (the list is never cut)', async () => {
    const client = new QueryClient();
    // A second refetch would hang instead of looping, so a pull loop shows up as a second call.
    let listRefetches = 0;
    vi.spyOn(client, 'invalidateQueries').mockImplementation(async (filters) => {
      if (filters?.queryKey === boardKey) return undefined;
      listRefetches += 1;
      return listRefetches === 1 ? undefined : new Promise<void>(() => undefined);
    });

    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey, openSocket }), { wrapper: wrapper(client) });
    act(() => sockets()[0]?.fire('open'));
    await flush();

    expect(listRefetches).toBe(1);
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
    renderHook(() => useBoardStream({ board: thread.board, sort: 'bump', queryKey: key, boardKey }), { wrapper: wrapper(new QueryClient()) });
    vi.unstubAllGlobals();

    expect(made.map((s) => s.url)).toEqual(['ws://localhost:3000/ws/boards/news']);
  });

  it('re-sorts with the new order when the sort changes', async () => {
    const client = new QueryClient();
    client.setQueryData(key, list([row('A', 30), row('B', 20)]));
    const { rerender } = renderHook(({ sort }: { readonly sort: 'bump' | 'new' }) => useBoardStream({ board: thread.board, sort, queryKey: key, boardKey, openSocket }), {
      wrapper: wrapper(client),
      initialProps: { sort: 'bump' },
    });

    rerender({ sort: 'new' });
    act(() =>
      sockets()[1]?.fire(
        'message',
        JSON.stringify({
          type: 'threads',
          upserted: [
            { ...row('A', 50, 2), createdAt: 1 },
            { ...row('B', 20), createdAt: 2 },
          ],
          deleted: [],
        }),
      ),
    );
    await flush();

    expect(sockets()[0]?.closed).toBe(true);
    expect(ids(client)).toEqual([id('B'), id('A')]);
  });
});
