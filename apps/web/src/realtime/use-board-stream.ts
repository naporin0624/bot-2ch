import type { BoardSlug, ThreadSort } from '@bot-2ch/domain/model';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { ThreadListData } from '../features/board/cache';
import { applyBoardFrameToList } from '../server/services/realtime/board-cache';
import { browserDefer, browserTimer, runInPage } from './run-in-page';
import { createStreamDriver } from './stream-driver';
import type { RereadOutcome, StreamSocket } from './stream-driver';
import { toWebSocketURL } from './ws-url';

export type BoardStreamOptions = {
  readonly board: BoardSlug;
  readonly sort: ThreadSort;
  /** The board view's infinite list (threadListKey(board, sort)). Keep it stable (useMemo / a factory). */
  readonly queryKey: QueryKey;
  readonly openSocket?: (url: string) => StreamSocket;
};

const openWebSocket = (url: string): StreamSocket => new WebSocket(url);

/** Nothing to re-read: the board room sends no deletions, so any post asked for counts as gone. */
const noReread = async (): Promise<RereadOutcome> => 'gone';

/**
 * Keeps the cached thread list current (design spec §2.3). The board room's frames carry row metadata and go
 * straight into the cache; the same stream automaton as the thread view (started at 0, never signalled)
 * refetches the list when the socket opens, the tab is shown, the browser goes online and every 45 s, and puts
 * the frames that came during a refetch back on top of its result.
 */
export const useBoardStream = ({ board, sort, queryKey, openSocket = openWebSocket }: BoardStreamOptions): void => {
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
          await queryClient.invalidateQueries({ queryKey });
          return { hasMore: false };
        },
        applyFrame: (frame) => queryClient.setQueryData<ThreadListData>(queryKey, (cached) => applyBoardFrameToList(cached, frame, sort)),
        reread: noReread,
      }),
    [board, sort, queryKey, openSocket, queryClient],
  );

  useEffect(
    // USEEFFECT_JUSTIFICATION: runs the board room's driver (WebSocket, timers, page events) while mounted; the
    // listeners only dispatch into the stream automaton, which decides the teardown.
    () => runInPage(driver),
    [driver],
  );
};
