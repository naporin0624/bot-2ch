import type { ThreadID } from '@bot-2ch/domain/model';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { useEffect } from 'react';
import { appendPosts } from '../features/thread/cache';
import type { ThreadPostsData } from '../features/thread/cache';
import { pageProgress } from '../server/services/realtime/thread-cache';
import type { ThreadPosts } from '../server/services/types';
import { browserTimer, runInPage } from './run-in-page';
import { createStreamDriver } from './stream-driver';
import type { StreamSocket } from './stream-driver';
import { toWebSocketURL } from './ws-url';

export type ThreadStreamOptions = {
  readonly threadID: ThreadID;
  /** The last no the SSR loader returned: posts between SSR and the socket opening are pulled on open. */
  readonly initialLastNo: number;
  /** The thread view's infinite query (threadPostsKey) the pulled pages are appended to. Keep it stable. */
  readonly queryKey: QueryKey;
  /** GET /api/threads/:id/posts?after=afterNo. Keep it stable. */
  readonly fetchPage: (threadID: ThreadID, afterNo: number, signal: AbortSignal) => Promise<ThreadPosts>;
  readonly openSocket?: (url: string) => StreamSocket;
};

export class ThreadCacheMissingError extends Error {
  constructor(readonly queryKey: QueryKey) {
    super('the thread posts query is not in the cache');
    this.name = 'ThreadCacheMissingError';
  }
}

const openWebSocket = (url: string): StreamSocket => new WebSocket(url);

/**
 * Keeps the cached thread caught up (design spec §2.3): the thread room's `posted` signal, the socket opening,
 * the tab being shown, going online and a 45 s tick each pull `after=lastSeenNo` (single flight) and append.
 */
export const useThreadStream = ({ threadID, initialLastNo, queryKey, fetchPage, openSocket = openWebSocket }: ThreadStreamOptions): void => {
  const queryClient = useQueryClient();

  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: subscribes to the thread room (WebSocket, timers, page events); the driver runs the
    // thread-stream automaton and the listeners only dispatch. Pulled pages go into the query cache.
    const driver = createStreamDriver({
      url: toWebSocketURL(`/ws/threads/${threadID}`, window.location.href),
      initialLastNo,
      openSocket,
      setTimer: browserTimer,
      jitter: Math.random,
      pull: async (afterNo, signal) => {
        const page = await fetchPage(threadID, afterNo, signal);
        // Unloaded or evicted: fail the pull so lastSeenNo stays put and the backoff pulls the range again.
        const cached = queryClient.getQueryData<ThreadPostsData>(queryKey);
        if (cached === undefined) throw new ThreadCacheMissingError(queryKey);
        queryClient.setQueryData<ThreadPostsData>(queryKey, appendPosts(cached, page));
        return pageProgress(page);
      },
    });
    return runInPage(driver);
  }, [threadID, initialLastNo, queryKey, fetchPage, openSocket, queryClient]);
};
