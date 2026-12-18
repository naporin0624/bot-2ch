import type { BoardSlug, Page, Thread, ThreadSort } from '@bot-2ch/domain/model';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { useEffect } from 'react';
import { applyBoardFrame } from '../server/services/realtime/board-cache';
import { browserTimer, runInPage } from './run-in-page';
import { createStreamDriver } from './stream-driver';
import type { StreamSocket } from './stream-driver';
import { toWebSocketURL } from './ws-url';

export type BoardStreamOptions = {
  readonly board: BoardSlug;
  readonly sort: ThreadSort;
  /** The query holding the board's first page (Page<Thread>). Keep it stable (useMemo / a factory). */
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
    const driver = createStreamDriver({
      url: toWebSocketURL(`/ws/boards/${board}`, window.location.href),
      initialLastNo: 0,
      openSocket,
      setTimer: browserTimer,
      jitter: Math.random,
      pull: async () => {
        await queryClient.invalidateQueries({ queryKey });
        return { hasMore: false };
      },
    });
    // The subscription ends with the driver: dispose releases the socket the frames come from.
    driver.subscribe((frame) => {
      queryClient.setQueryData<Page<Thread>>(queryKey, (cached) => applyBoardFrame(cached, frame, sort));
    });
    return runInPage(driver);
  }, [board, sort, queryKey, openSocket, queryClient]);
};
