import type { BoardSlug, ThreadSort } from '@bot-2ch/domain/model';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { ThreadListData } from '../features/board/cache';
import { applyBoardFrameToList } from '../server/services/realtime/board-cache';
import type { BoardFrame } from '../server/services/realtime/wire';
import { browserTimer, runInPage } from './run-in-page';
import { createStreamDriver } from './stream-driver';
import type { StreamSocket } from './stream-driver';
import { toWebSocketURL } from './ws-url';

export type BoardStreamOptions = {
  readonly board: BoardSlug;
  readonly sort: ThreadSort;
  /** The board view's infinite list (threadListKey(board, sort)). Keep it stable (useMemo / a factory). */
  readonly queryKey: QueryKey;
  readonly openSocket?: (url: string) => StreamSocket;
};

const openWebSocket = (url: string): StreamSocket => new WebSocket(url);

/**
 * Keeps the cached thread list current (design spec §2.3). The board room's frames carry row metadata and go
 * straight into the cache; the same stream automaton as the thread view (started at 0, never signalled)
 * refetches the list when the socket opens, the tab is shown, the browser goes online and every 45 s.
 */
export const useBoardStream = ({ board, sort, queryKey, openSocket = openWebSocket }: BoardStreamOptions): void => {
  const queryClient = useQueryClient();

  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: subscribes to the board room (WebSocket, timers, page events); the driver runs the
    // thread-stream automaton and the listeners only dispatch. Frames and refetches go into the query cache.
    const apply = (frame: BoardFrame) => queryClient.setQueryData<ThreadListData>(queryKey, (cached) => applyBoardFrameToList(cached, frame, sort));
    // Frames since the current refetch began: its pages may have been read before them, so they go on again.
    let sinceRefetch: readonly BoardFrame[] = [];
    const driver = createStreamDriver({
      url: toWebSocketURL(`/ws/boards/${board}`, window.location.href),
      initialLastNo: 0,
      openSocket,
      setTimer: browserTimer,
      jitter: Math.random,
      pull: async () => {
        sinceRefetch = [];
        await queryClient.invalidateQueries({ queryKey });
        for (const frame of sinceRefetch) apply(frame);
        return { hasMore: false };
      },
    });
    // The subscription ends with the driver: dispose releases the socket the frames come from.
    driver.subscribe((frame) => {
      sinceRefetch = [...sinceRefetch, frame];
      apply(frame);
    });
    return runInPage(driver);
  }, [board, sort, queryKey, openSocket, queryClient]);
};
