import type { BoardSlug } from '@bot-2ch/domain/model';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { browserDefer, browserTimer, runInPage } from './run-in-page';
import { createStreamDriver } from './stream-driver';
import type { StreamSocket } from './stream-driver';
import { toWebSocketURL } from './ws-url';

export type BoardRefreshOptions = {
  readonly board: BoardSlug;
  /** The list to pull again; keep it stable (useMemo / a factory). */
  readonly queryKey: QueryKey;
  readonly openSocket?: (url: string) => StreamSocket;
};

const openWebSocket = (url: string): StreamSocket => new WebSocket(url);

const noReread = async (): Promise<void> => undefined;

/**
 * A list derived from one board (its 勢い ranking) follows the board room with the same stream automaton as
 * useBoardStream: a frame is only the signal, and the list is pulled again by marking its query stale.
 */
export const useBoardRefresh = ({ board, queryKey, openSocket = openWebSocket }: BoardRefreshOptions): void => {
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
        applyFrame: () => {
          void queryClient.invalidateQueries({ queryKey });
        },
        reread: noReread,
      }),
    [board, queryKey, openSocket, queryClient],
  );

  useEffect(
    // USEEFFECT_JUSTIFICATION: runs the board room's driver (WebSocket, timers, page events) while mounted.
    () => runInPage(driver),
    [driver],
  );
};
