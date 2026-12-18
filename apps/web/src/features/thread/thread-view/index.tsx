import type { Thread, ThreadID } from '@bot-2ch/domain/model';
import { useSuspenseInfiniteQuery } from '@tanstack/react-query';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from 'react-aria-components';
import { useApiClient } from '../../api/api-context';
import { threadPostsQueryOptions } from '../../api/queries';
import { type Driver, createDriver } from '../../automaton/driver';
import { useThreadStream } from '../../realtime-port';
import { postElementID } from '../../markdown/reply-anchor';
import { flattenPosts, highlightAllowances, lastLoadedNo, latestThread } from '../cache';
import { type FollowEffect, type FollowEvent, type FollowState, fx, initialFollow, transition, unreadCount } from '../follow';
import { PostItem } from '../post-item';
import { ReplyAnchor } from '../reply-anchor';
import { ThreadProvider } from '../thread-context';
import * as styles from './styles.css';

/** The end sentinel within this many pixels of the viewport bottom counts as "at the end". */
const AT_END_PX = 48;
const ISSUED: FollowEvent = { kind: 'issued' };

/** Measured on the sentinel scrollToBottom aims at, so a landed scroll always counts as at the end. */
const isAtEnd = (end: HTMLElement | null): boolean => end !== null && end.getBoundingClientRect().bottom <= window.innerHeight + AT_END_PX;

const scrollBehavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

const runFollow = (effect: FollowEffect, end: RefObject<HTMLElement | null>): void => {
  switch (effect.kind) {
    case 'scrollToBottom':
      end.current?.scrollIntoView({ block: 'end', behavior: scrollBehavior() });
      return;
    case 'focusPost':
      // The pressed control is gone: the reader goes on from that post. Our own scroll (if any) does the moving.
      document.getElementById(postElementID(effect.no))?.focus({ preventScroll: true });
      return;
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

const createFollow = (lastNo: number, end: RefObject<HTMLElement | null>): Driver<FollowState, FollowEvent> =>
  createDriver<FollowState, FollowEvent, FollowEffect>(initialFollow(lastNo), {
    transition,
    fx,
    issued: ISSUED,
    run: (effect) => runFollow(effect, end),
  });

/** Driver of the follow automaton: window scroll events and the reader's presses in; scrollIntoView and focus out. */
const useFollow = (lastNo: number, firstNo: number, hasOlder: boolean) => {
  const end = useRef<HTMLDivElement>(null);
  const [driver] = useState(() => createFollow(lastNo, end));
  const state = useSyncExternalStore(driver.subscribe, driver.getState, driver.getState);
  // The last loaded no as of the last commit, for leftBottom events fired between renders.
  const lastNoRef = useRef(lastNo);

  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: subscribes to window scroll (an external event) and only dispatches into the follow automaton
    let lastY = window.scrollY;
    const measure = () => {
      // Our own scrolls only go down and appended posts fire no scroll event: moving up is the reader
      // (wheel, keys, scrollbar, a `#res-N` jump).
      const movedUp = window.scrollY < lastY;
      lastY = window.scrollY;
      if (movedUp) driver.dispatch({ kind: 'userScrolled' });
      driver.dispatch(isAtEnd(end.current) ? { kind: 'atBottom' } : { kind: 'leftBottom', lastNo: lastNoRef.current });
    };
    window.addEventListener('scroll', measure, { passive: true });
    // The page can grow under the reader with no scroll event ("続きを読む", a resize): measure again then.
    const list = end.current?.parentElement;
    const resize = typeof ResizeObserver === 'undefined' || list == null ? undefined : new ResizeObserver(measure);
    resize?.observe(list as HTMLElement);
    measure();
    return () => {
      window.removeEventListener('scroll', measure);
      resize?.disconnect();
    };
  }, [driver]);

  useLayoutEffect(() => {
    // USEEFFECT_JUSTIFICATION: new posts are in the DOM only after this commit; the automaton decides whether to follow them
    lastNoRef.current = lastNo;
    driver.dispatch({ kind: 'postsArrived' });
  }, [driver, lastNo]);

  useLayoutEffect(() => {
    // USEEFFECT_JUSTIFICATION: an older page is in the DOM only after this commit; the automaton decides whether its first post takes focus
    driver.dispatch({ kind: 'olderShown', firstNo, hasMore: hasOlder });
  }, [driver, firstNo, hasOlder]);

  const jump = useCallback(() => driver.dispatch({ kind: 'jump', lastNo: lastNoRef.current }), [driver]);
  const olderRequested = useCallback(() => driver.dispatch({ kind: 'olderRequested' }), [driver]);
  const olderFailed = useCallback(() => driver.dispatch({ kind: 'olderFailed' }), [driver]);
  return { end, unread: unreadCount(state, lastNo), jump, olderRequested, olderFailed };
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
  const lastNo = lastLoadedNo(data);
  useThreadStream(threadID, lastNo);
  const posts = useMemo(() => flattenPosts(data), [data]);
  const allowances = useMemo(() => highlightAllowances(data), [data]);
  const thread = latestThread(data);
  const { end, unread, jump, olderRequested, olderFailed } = useFollow(lastNo, posts[0]?.no ?? 0, hasPreviousPage);
  const handleOlder = useCallback(async () => {
    olderRequested();
    try {
      await fetchPreviousPage({ throwOnError: true });
    } catch (error) {
      olderFailed();
      console.error('[thread] older posts', error);
    }
  }, [fetchPreviousPage, olderRequested, olderFailed]);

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
              <PostItem threadID={threadID} post={post} anchor={ReplyAnchor} variant="list" highlightChars={allowances.get(post.no) ?? 0} />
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
