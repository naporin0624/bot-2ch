import type { Post, PostNo, ThreadID } from '@bot-2ch/domain/model';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { ApiError } from '../features/api/client';
import { appendPosts, markThreadDeleted, replacePost } from '../features/thread/cache';
import type { ThreadPostsData } from '../features/thread/cache';
import { pageProgress } from '../server/services/realtime/thread-cache';
import type { ThreadPosts } from '../server/services/types';
import { browserDefer, browserTimer, runInPage } from './run-in-page';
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
  /** GET /api/threads/:id/posts/:no, for a post a moderator deleted. Keep it stable. */
  readonly fetchPost: (threadID: ThreadID, no: PostNo, signal: AbortSignal) => Promise<Post>;
  /** The key of a single post's query (the `>>N` preview), replaced with the re-read post. Keep it stable. */
  readonly postKey: (threadID: ThreadID, no: PostNo) => QueryKey;
  readonly openSocket?: (url: string) => StreamSocket;
};

export class ThreadCacheMissingError extends Error {
  constructor(readonly queryKey: QueryKey) {
    super('the thread posts query is not in the cache');
    this.name = 'ThreadCacheMissingError';
  }
}

const openWebSocket = (url: string): StreamSocket => new WebSocket(url);

/** A 404 (the post or its thread is gone) settles the read; any other failure still throws and is retried. */
const goneOn404 = async <T>(pending: Promise<T>): Promise<T | 'gone'> => {
  try {
    return await pending;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return 'gone';
    throw error;
  }
};

/** A deleted thread has nothing more to pull. */
const GONE = { hasMore: false } as const;

/** Nothing to apply: the thread room sends no board frames. */
const noFrames = (): void => undefined;

/**
 * Keeps the cached thread caught up (design spec §2.3): the thread room's `posted` signal, the socket opening,
 * the tab being shown, going online and a 45 s tick each pull `after=lastSeenNo` (single flight) and append; a
 * `deleted` signal re-reads that post and swaps it in (the list and its `>>N` preview).
 * The driver outlives the effect, so StrictMode's unmount / mount keeps the socket.
 */
export const useThreadStream = ({ threadID, initialLastNo, queryKey, fetchPage, fetchPost, postKey, openSocket = openWebSocket }: ThreadStreamOptions): void => {
  const queryClient = useQueryClient();

  const driver = useMemo(
    () =>
      createStreamDriver({
        url: () => toWebSocketURL(`/ws/threads/${threadID}`, window.location.href),
        initialLastNo,
        openSocket,
        setTimer: browserTimer,
        defer: browserDefer,
        jitter: Math.random,
        pull: async (afterNo, signal) => {
          const page = await goneOn404(fetchPage(threadID, afterNo, signal));
          if (page === 'gone') {
            queryClient.setQueryData<ThreadPostsData>(queryKey, (cached) => (cached === undefined ? cached : markThreadDeleted(cached, Date.now())));
            return GONE;
          }
          // Unloaded or evicted: fail the pull so lastSeenNo stays put and the backoff pulls the range again.
          const cached = queryClient.getQueryData<ThreadPostsData>(queryKey);
          if (cached === undefined) throw new ThreadCacheMissingError(queryKey);
          queryClient.setQueryData<ThreadPostsData>(queryKey, appendPosts(cached, page));
          return pageProgress(page);
        },
        applyFrame: noFrames,
        reread: async (no, signal) => {
          const post = await goneOn404(fetchPost(threadID, no as PostNo, signal));
          if (post === 'gone') return;
          queryClient.setQueryData<ThreadPostsData>(queryKey, (cached) => (cached === undefined ? cached : replacePost(cached, post)));
          queryClient.setQueryData<Post>(postKey(threadID, post.no), post);
        },
      }),
    [threadID, initialLastNo, queryKey, fetchPage, fetchPost, postKey, openSocket, queryClient],
  );

  useEffect(
    // USEEFFECT_JUSTIFICATION: runs the thread room's driver (WebSocket, timers, page events) while mounted; the
    // listeners only dispatch into the stream automaton, which decides the teardown.
    () => runInPage(driver),
    [driver],
  );
};
