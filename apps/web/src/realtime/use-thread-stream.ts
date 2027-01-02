import type { ShownPost, PostNo, ThreadID } from '@bot-2ch/domain/model';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { ApiError } from '../features/api/client';
import { appendPosts, markThreadDeleted, replacePost, withKnownDeletions } from '../features/thread/cache';
import type { ThreadPostsData } from '../features/thread/cache';
import { staleAfterPull, staleAfterReread } from '../features/thread/stale-links';
import { pageProgress } from '../server/services/realtime/thread-cache';
import type { ShownThreadPosts } from '../server/services/types';
import { RefusalWait } from './refusal-wait';
import { RereadPace } from './reread-pace';
import { browserDefer, browserTimer, runInPage } from './run-in-page';
import { createStreamDriver } from './stream-driver';
import type { StreamDriver, StreamSocket } from './stream-driver';
import { toWebSocketURL } from './ws-url';

export type ThreadStreamOptions = {
  readonly threadID: ThreadID;
  /** The last no the SSR loader returned: posts between SSR and the socket opening are pulled on open. */
  readonly initialLastNo: number;
  /** The thread view's infinite query (threadPostsKey) the pulled pages are appended to. Keep it stable. */
  readonly queryKey: QueryKey;
  /** GET /api/threads/:id/posts?after=afterNo. Keep it stable. */
  readonly fetchPage: (threadID: ThreadID, afterNo: number, signal: AbortSignal) => Promise<ShownThreadPosts>;
  /** GET /api/threads/:id/posts/:no, for a post that was deleted or whose links (a question's, a thread that left it) changed. Keep it stable. */
  readonly fetchPost: (threadID: ThreadID, no: PostNo, signal: AbortSignal) => Promise<ShownPost>;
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

/** Each is read on its own, with its own retries: a failure touches neither the pull nor the read that asked. */
const rereadAll = (driver: StreamDriver<StreamSocket>, nos: readonly PostNo[]): void => {
  for (const no of nos) driver.dispatch({ kind: 'postDeleted', no });
};

/** Nothing to apply: the thread room sends no board frames. */
const noFrames = (): void => undefined;

/**
 * Keeps the cached thread caught up (design spec §2.3): the thread room's `posted` signal, the socket opening,
 * the tab being shown, going online and a 45 s tick each pull `after=lastSeenNo` (single flight) and append; a
 * `deleted` signal (also sent when a link of the post changed: a question's, a thread that left it) re-reads that post
 * and swaps it in (the list and its `>>N` preview). Posts whose question links are out of date after either are
 * re-read too (stale-links.ts).
 * The driver outlives the effect, so StrictMode's unmount / mount keeps the socket.
 */
export const useThreadStream = ({ threadID, initialLastNo, queryKey, fetchPage, fetchPost, postKey, openSocket = openWebSocket }: ThreadStreamOptions): void => {
  const queryClient = useQueryClient();

  const driver = useMemo(() => {
    const pace = new RereadPace();
    const refusal = new RefusalWait();
    const stream: StreamDriver<StreamSocket> = createStreamDriver({
      url: () => toWebSocketURL(`/ws/threads/${threadID}`, window.location.href),
      initialLastNo,
      openSocket,
      setTimer: browserTimer,
      defer: browserDefer,
      jitter: Math.random,
      pull: async (afterNo, signal) => {
        const page = await goneOn404(refusal.read(async () => fetchPage(threadID, afterNo, signal)));
        if (page === 'gone') {
          queryClient.setQueryData<ThreadPostsData>(queryKey, (cached) => (cached === undefined ? cached : markThreadDeleted(cached, Date.now())));
          return GONE;
        }
        // Unloaded or evicted: fail the pull so lastSeenNo stays put and the backoff pulls the range again.
        const cached = queryClient.getQueryData<ThreadPostsData>(queryKey);
        if (cached === undefined) throw new ThreadCacheMissingError(queryKey);
        const pulled = withKnownDeletions(page, (no) => queryClient.getQueryData<ShownPost>(postKey(threadID, no)));
        const next = appendPosts(cached, pulled);
        queryClient.setQueryData<ThreadPostsData>(queryKey, next);
        rereadAll(stream, staleAfterPull(next, pulled.posts));
        return pageProgress(page);
      },
      applyFrame: noFrames,
      reread: async (no, signal) => {
        await pace.turn(signal);
        signal.throwIfAborted();
        const post = await goneOn404(refusal.read(async () => fetchPost(threadID, no as PostNo, signal)));
        if (post === 'gone') return;
        queryClient.setQueryData<ThreadPostsData>(queryKey, (cached) => (cached === undefined ? cached : replacePost(cached, post)));
        // A preview read sent before this one would answer last, with the post as it was.
        await queryClient.cancelQueries({ queryKey: postKey(threadID, post.no) });
        queryClient.setQueryData<ShownPost>(postKey(threadID, post.no), post);
        rereadAll(stream, staleAfterReread(queryClient.getQueryData<ThreadPostsData>(queryKey), post));
      },
    });
    return stream;
  }, [threadID, initialLastNo, queryKey, fetchPage, fetchPost, postKey, openSocket, queryClient]);

  useEffect(
    // USEEFFECT_JUSTIFICATION: runs the thread room's driver (WebSocket, timers, page events) while mounted; the
    // listeners only dispatch into the stream automaton, which decides the teardown.
    () => runInPage(driver),
    [driver],
  );
};
