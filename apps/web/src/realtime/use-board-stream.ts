import type { BoardSlug, ThreadSort } from '@bot-2ch/domain/model';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { ThreadListData } from '../features/board/cache';
import type { BoardRoomFrame } from '../server/services/realtime/wire';
import { applyBoardFrameToList } from '../server/services/realtime/board-cache';
import { browserDefer, browserTimer, runInPage } from './run-in-page';
import { createStreamDriver } from './stream-driver';
import type { StreamSocket } from './stream-driver';
import { toWebSocketURL } from './ws-url';

export type BoardStreamOptions = {
  readonly board: BoardSlug;
  readonly sort: ThreadSort;
  /** The board view's infinite list (threadListKey(board, sort)). Keep it stable (useMemo / a factory). */
  readonly queryKey: QueryKey;
  /** The board's own query (boardQueryOptions): pulled again so a deleted board shows its 404. Keep it stable. */
  readonly boardKey: QueryKey;
  readonly openSocket?: (url: string) => StreamSocket;
};

const openWebSocket = (url: string): StreamSocket => new WebSocket(url);

/** The refetch's failure (the 404 of a deleted board) stays in the query's state, where the header reads it. */
const refetchBoard = async (queryClient: QueryClient, boardKey: QueryKey): Promise<void> => {
  try {
    await queryClient.invalidateQueries({ queryKey: boardKey, exact: true });
  } catch (error) {
    console.error('[board] refetch after boardDeleted', error);
  }
};

/** Nothing to re-read: the board room sends no deletions, so any post asked for is answered at once. */
const noReread = async (): Promise<void> => undefined;

type BoardKeys = { readonly queryKey: QueryKey; readonly boardKey: QueryKey; readonly sort: ThreadSort };

/** Thread rows go into the list; a deleted board is only a reason to pull the board (its 404 is the notice). */
const applyBoardRoomFrame = (queryClient: QueryClient, keys: BoardKeys, frame: BoardRoomFrame): void => {
  switch (frame.type) {
    case 'threads':
      queryClient.setQueryData<ThreadListData>(keys.queryKey, (cached) => applyBoardFrameToList(cached, frame, keys.sort));
      return;
    case 'boardDeleted':
      void refetchBoard(queryClient, keys.boardKey);
      return;
    default: {
      const _exhaustive: never = frame;
      return _exhaustive;
    }
  }
};

/**
 * Keeps the cached thread list current (design spec §2.3). The board room's frames carry row metadata and go
 * straight into the cache; the same stream automaton as the thread view (started at 0, never signalled)
 * refetches the list when the socket opens, the tab is shown, the browser goes online and every 45 s, and puts
 * the frames that came during a refetch back on top of its result.
 */
export const useBoardStream = ({ board, sort, queryKey, boardKey, openSocket = openWebSocket }: BoardStreamOptions): void => {
  const queryClient = useQueryClient();

  const driver = useMemo(
    () =>
      createStreamDriver({
        url: () => toWebSocketURL(`/ws/boards/${board}`, window.location.href),
        initialLastNo: 0,
        openSocket,
        setTimer: browserTimer,
        defer: browserDefer,
        jitter: Math.random,
        pull: async () => {
          // The board first: its 404 is never retried, while the list of a deleted board would be.
          await queryClient.invalidateQueries({ queryKey: boardKey, exact: true });
          await queryClient.invalidateQueries({ queryKey });
          return { hasMore: false };
        },
        applyFrame: (frame) => applyBoardRoomFrame(queryClient, { queryKey, boardKey, sort }, frame),
        reread: noReread,
      }),
    [board, sort, queryKey, boardKey, openSocket, queryClient],
  );

  useEffect(
    // USEEFFECT_JUSTIFICATION: runs the board room's driver (WebSocket, timers, page events) while mounted; the
    // listeners only dispatch into the stream automaton, which decides the teardown.
    () => runInPage(driver),
    [driver],
  );
};
