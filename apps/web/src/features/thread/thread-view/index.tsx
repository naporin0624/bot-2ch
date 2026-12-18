import type { Thread, ThreadID } from '@bot-2ch/domain/model';
import { useSuspenseInfiniteQuery } from '@tanstack/react-query';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from 'react-aria-components';
import { useApiClient } from '../../api/api-context';
import { threadPostsQueryOptions } from '../../api/queries';
import { type Driver, createDriver } from '../../automaton/driver';
import { useThreadStream } from '../../realtime-port';
import { flattenPosts, lastLoadedNo, latestThread } from '../cache';
import { type FollowEffect, type FollowEvent, type FollowState, fx, initialFollow, transition, unreadCount } from '../follow';
import { PostItem } from '../post-item';
import { ReplyAnchor } from '../reply-anchor';
import { ThreadProvider } from '../thread-context';
import * as styles from './styles.css';

/** Within this many pixels of the end counts as "at the end". */
const AT_END_PX = 48;
const SCROLL_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const ISSUED: FollowEvent = { kind: 'issued' };

const isAtEnd = (): boolean => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - AT_END_PX;

const scrollBehavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

const createFollow = (lastNo: number, end: RefObject<HTMLElement | null>): Driver<FollowState, FollowEvent> =>
  createDriver<FollowState, FollowEvent, FollowEffect>(initialFollow(lastNo), {
    transition,
    fx,
    issued: ISSUED,
    run: () => end.current?.scrollIntoView({ block: 'end', behavior: scrollBehavior() }),
  });

/** Driver of the follow automaton: window scroll / input listeners in, scrollIntoView out. */
const useFollow = (lastNo: number) => {
  const end = useRef<HTMLDivElement>(null);
  const [driver] = useState(() => createFollow(lastNo, end));
  const state = useSyncExternalStore(driver.subscribe, driver.getState, driver.getState);
  // The last loaded no as of the last commit, for leftBottom events fired between renders.
  const lastNoRef = useRef(lastNo);

  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: subscribes to window scroll and scroll-causing input (external events) and only dispatches into the follow automaton
    const measure = () => driver.dispatch(isAtEnd() ? { kind: 'atBottom' } : { kind: 'leftBottom', lastNo: lastNoRef.current });
    const input = () => driver.dispatch({ kind: 'userScrolled' });
    const key = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) input();
    };
    const options = { passive: true } as const;
    window.addEventListener('scroll', measure, options);
    window.addEventListener('wheel', input, options);
    window.addEventListener('touchmove', input, options);
    window.addEventListener('keydown', key);
    measure();
    return () => {
      window.removeEventListener('scroll', measure);
      window.removeEventListener('wheel', input);
      window.removeEventListener('touchmove', input);
      window.removeEventListener('keydown', key);
    };
  }, [driver]);

  useLayoutEffect(() => {
    // USEEFFECT_JUSTIFICATION: new posts are in the DOM only after this commit; the automaton decides whether to follow them
    lastNoRef.current = lastNo;
    driver.dispatch({ kind: 'postsArrived' });
  }, [driver, lastNo]);

  const jump = useCallback(() => driver.dispatch({ kind: 'jump' }), [driver]);
  return { end, unread: unreadCount(state, lastNo), jump };
};

const ThreadNotice = ({ thread }: { readonly thread: Thread }) => {
  switch (thread.state.kind) {
    case 'open':
      return null;
    case 'full':
      return <p className={styles.notice}>このスレッドは 1000 を超えました。もう書き込めません。</p>;
    case 'archived':
      return <p className={styles.notice}>このスレッドは過去ログです。</p>;
    case 'deleted':
      return <p className={styles.notice}>このスレッドは削除されました。</p>;
    default: {
      const _exhaustive: never = thread.state;
      return _exhaustive;
    }
  }
};

const NewPostsBadge = ({ unread, onJump }: { readonly unread: number; readonly onJump: () => void }) => (
  <div className={styles.badgeRoot} aria-live="polite">
    {unread > 0 ? (
      <Button className={styles.badge} onPress={onJump}>
        新着 {unread} 件
      </Button>
    ) : null}
  </div>
);

/** A thread (design spec §9): read from the tail, older posts on request, new posts followed or counted. */
export const ThreadView = ({ threadID }: { readonly threadID: ThreadID }) => {
  const client = useApiClient();
  const { data, hasPreviousPage, fetchPreviousPage, isFetchingPreviousPage } = useSuspenseInfiniteQuery(threadPostsQueryOptions(client, threadID));
  useThreadStream(threadID);
  const posts = useMemo(() => flattenPosts(data), [data]);
  const thread = latestThread(data);
  const { end, unread, jump } = useFollow(lastLoadedNo(data));
  const handleOlder = useCallback(async () => {
    try {
      await fetchPreviousPage();
    } catch (error) {
      console.error('[thread] older posts', error);
    }
  }, [fetchPreviousPage]);

  return (
    <ThreadProvider threadID={threadID}>
      <article className={styles.root} aria-labelledby="thread-title">
        <header className={styles.header}>
          <h1 className={styles.title} id="thread-title">
            {thread?.title ?? ''}
          </h1>
          {thread === undefined ? null : <ThreadNotice thread={thread} />}
        </header>
        {hasPreviousPage ? (
          <Button className={styles.older} onPress={handleOlder} isPending={isFetchingPreviousPage}>
            {isFetchingPreviousPage ? '読み込み中…' : '前のレスを読む'}
          </Button>
        ) : null}
        <ol className={styles.posts}>
          {posts.map((post) => (
            <li key={post.no} className={styles.post}>
              <PostItem threadID={threadID} post={post} anchor={ReplyAnchor} variant="list" />
            </li>
          ))}
        </ol>
        <div ref={end} className={styles.end} />
        <NewPostsBadge unread={unread} onJump={jump} />
      </article>
    </ThreadProvider>
  );
};

export const ThreadSkeleton = () => (
  <div className={styles.root} aria-busy="true">
    <p className={styles.notice}>スレッドを読み込み中…</p>
  </div>
);
