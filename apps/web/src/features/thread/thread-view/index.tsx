import type { Thread, ThreadID } from '@bot-2ch/domain/model';
import { useSuspenseInfiniteQuery } from '@tanstack/react-query';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from 'react-aria-components';
import { useApiClient } from '../../api/api-context';
import { threadPostsQueryOptions } from '../../api/queries';
import { type Driver, createDriver } from '../../automaton/driver';
import { useThreadStream } from '../../realtime-port';
import { postElementID } from '../../markdown/reply-anchor';
import { flattenPosts, highlightAllowances, lastLoadedNo, latestThread, olderPageTop } from '../cache';
import { type FollowEffect, type FollowEvent, type FollowState, fx, initialFollow, transition, unreadCount } from '../follow';
import { PostItem } from '../post-item';
import { ReplyAnchor } from '../reply-anchor';
import { ThreadProvider } from '../thread-context';
import * as styles from './styles.css';

/** The start sentinel this many pixels above the viewport top still counts as "at the top". */
const AT_TOP_PX = 48;
const ISSUED: FollowEvent = { kind: 'issued' };
/** Reader input: a scroll after one of these is the reader's, not ours (ours go both ways). */
const READER_INPUTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

type Anchors = { readonly start: RefObject<HTMLDivElement | null>; readonly list: RefObject<HTMLOListElement | null> };

const isAtTop = (start: HTMLElement | null): boolean => start !== null && start.getBoundingClientRect().top >= -AT_TOP_PX;

const scrollBehavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

/**
 * Posts went in above `topNo`, the newest post before them: scroll down by their height (plus the sub-pixel the last
 * hold left), before paint. Returns what the window could not take, so holds do not drift.
 */
const holdPosition = (topNo: number, residual: number, list: HTMLOListElement | null): number => {
  const item = document.getElementById(postElementID(topNo))?.closest('li');
  if (item == null || list === null) return residual;
  const wanted = item.getBoundingClientRect().top - list.getBoundingClientRect().top + residual;
  const before = window.scrollY;
  window.scrollBy({ top: wanted, behavior: 'instant' });
  return wanted - (window.scrollY - before);
};

const runFollow = (effect: FollowEffect, anchors: Anchors, dispatch: (event: FollowEvent) => void): void => {
  switch (effect.kind) {
    case 'scrollToTop':
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
      return;
    case 'holdPosition':
      dispatch({ kind: 'held', residual: holdPosition(effect.topNo, effect.residual, anchors.list.current) });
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

const createFollow = (lastNo: number, anchors: Anchors): Driver<FollowState, FollowEvent> =>
  createDriver<FollowState, FollowEvent, FollowEffect>(initialFollow(lastNo), {
    transition,
    fx,
    issued: ISSUED,
    run: (effect, dispatch) => runFollow(effect, anchors, dispatch),
  });

/** Calls back when the element resizes; returns the stop. A no-op where ResizeObserver is missing. */
const observeResize = (element: HTMLElement | undefined, callback: () => void): (() => void) => {
  if (element === undefined || typeof ResizeObserver === 'undefined') return () => undefined;
  const observer = new ResizeObserver(callback);
  observer.observe(element);
  return () => observer.disconnect();
};

/** Window scroll, list resizes and reader input in; the automaton decides. */
const useFollowMeasure = (driver: Driver<FollowState, FollowEvent>, start: RefObject<HTMLDivElement | null>, lastNo: RefObject<number>): void => {
  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: subscribes to window scroll, list resizes and reader input (external events) and only dispatches into the follow automaton
    const measure = () => driver.dispatch(isAtTop(start.current) ? { kind: 'seesTop' } : { kind: 'leftTop', lastNo: lastNo.current });
    const userScrolled = () => driver.dispatch({ kind: 'userScrolled' });
    window.addEventListener('scroll', measure, { passive: true });
    for (const input of READER_INPUTS) window.addEventListener(input, userScrolled, { passive: true });
    const stopResize = observeResize(start.current?.parentElement ?? undefined, measure);
    measure();
    return () => {
      window.removeEventListener('scroll', measure);
      for (const input of READER_INPUTS) window.removeEventListener(input, userScrolled);
      stopResize();
    };
  }, [driver, start, lastNo]);
};

/** Driver of the follow automaton: measurements and the reader's presses in; scrolls and focus out. */
const useFollow = (lastNo: number, olderTop: number | undefined, hasOlder: boolean) => {
  const start = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [driver] = useState(() => createFollow(lastNo, { start, list }));
  const state = useSyncExternalStore(driver.subscribe, driver.getState, driver.getState);
  // The newest loaded no as of the last commit: for leftTop events between renders and the next arrival's topNo.
  const lastNoRef = useRef(lastNo);
  useFollowMeasure(driver, start, lastNoRef);

  useLayoutEffect(() => {
    // USEEFFECT_JUSTIFICATION: new posts are in the DOM only after this commit; the automaton decides whether to hold the reader's place before paint
    const topNo = lastNoRef.current;
    lastNoRef.current = lastNo;
    if (lastNo > topNo) driver.dispatch({ kind: 'postsArrived', topNo });
  }, [driver, lastNo]);

  useLayoutEffect(() => {
    // USEEFFECT_JUSTIFICATION: an older page is in the DOM only after this commit; the automaton decides whether its newest post takes focus
    if (olderTop !== undefined) driver.dispatch({ kind: 'olderShown', no: olderTop, hasMore: hasOlder });
  }, [driver, olderTop, hasOlder]);

  const jump = useCallback(() => driver.dispatch({ kind: 'jump', lastNo: lastNoRef.current }), [driver]);
  const olderRequested = useCallback(() => driver.dispatch({ kind: 'olderRequested' }), [driver]);
  const olderFailed = useCallback(() => driver.dispatch({ kind: 'olderFailed' }), [driver]);
  return { start, list, unread: unreadCount(state, lastNo), jump, olderRequested, olderFailed };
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

/** Always mounted (a polite live region) and zero-height, so the badge never shifts the list when it shows. */
const NewPostsBadge = ({ unread, onJump }: { readonly unread: number; readonly onJump: () => void }) => (
  <div className={styles.badgeRoot} aria-live="polite">
    {unread > 0 ? (
      <Button className={styles.badge} onPress={onJump}>
        <span aria-hidden="true">▲ </span>新着 {unread} 件
      </Button>
    ) : null}
  </div>
);

/** A thread (design spec §9): newest post first, older pages below on request, new posts shown at the top or counted. */
export const ThreadView = ({ threadID }: { readonly threadID: ThreadID }) => {
  const client = useApiClient();
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(threadPostsQueryOptions(client, threadID));
  const lastNo = lastLoadedNo(data);
  useThreadStream(threadID, lastNo);
  const posts = useMemo(() => flattenPosts(data), [data]);
  const allowances = useMemo(() => highlightAllowances(data), [data]);
  const thread = latestThread(data);
  const { start, list, unread, jump, olderRequested, olderFailed } = useFollow(lastNo, olderPageTop(data), hasNextPage);
  const handleOlder = useCallback(async () => {
    olderRequested();
    try {
      await fetchNextPage({ throwOnError: true });
    } catch (error) {
      olderFailed();
      console.error('[thread] older posts', error);
    }
  }, [fetchNextPage, olderRequested, olderFailed]);

  return (
    <ThreadProvider threadID={threadID}>
      <article className={styles.root} aria-labelledby="thread-title" data-scroll-anchoring="manual">
        <header className={styles.header}>
          <h1 className={styles.title} id="thread-title">
            {thread?.title ?? ''}
          </h1>
          {thread === undefined ? null : <ThreadNotice thread={thread} />}
        </header>
        <NewPostsBadge unread={unread} onJump={jump} />
        <div ref={start} className={styles.start} />
        <ol ref={list} className={styles.posts}>
          {posts.map((post) => (
            <li key={post.no} className={styles.post}>
              <PostItem threadID={threadID} post={post} anchor={ReplyAnchor} variant="list" highlightChars={allowances.get(post.no) ?? 0} />
            </li>
          ))}
        </ol>
        {hasNextPage ? (
          <Button className={styles.older} onPress={handleOlder} isPending={isFetchingNextPage}>
            {isFetchingNextPage ? '読み込み中…' : '古いレスを読む'}
          </Button>
        ) : null}
      </article>
    </ThreadProvider>
  );
};

export const ThreadSkeleton = () => (
  <div className={styles.root} aria-busy="true">
    <p className={styles.notice}>スレッドを読み込み中…</p>
  </div>
);
