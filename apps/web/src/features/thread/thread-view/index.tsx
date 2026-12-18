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
import { type FollowEffect, type FollowEvent, type FollowState, fx, initialFollow, readerInputOf, transition, unreadCount } from '../follow';
import { PostItem } from '../post-item';
import { ReplyAnchor } from '../reply-anchor';
import { ThreadProvider } from '../thread-context';
import { type Place, createPlace } from './place';
import * as styles from './styles.css';

/** The start sentinel this many pixels above the viewport top still counts as "at the top". */
const AT_TOP_PX = 48;
const ISSUED: FollowEvent = { kind: 'issued' };
const LAYOUT_CHANGED: FollowEvent = { kind: 'layoutChanged' };
/** Reader input: a scroll after one of these is the reader's, not ours (ours go both ways). */
const READER_INPUTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

const isAtTop = (start: HTMLElement | null): boolean => start !== null && start.getBoundingClientRect().top >= -AT_TOP_PX;

const scrollBehavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

const runFollow = (effect: FollowEffect, place: Place, dispatch: (event: FollowEvent) => void): void => {
  switch (effect.kind) {
    case 'scrollToTop':
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
      return;
    case 'holdPosition':
      dispatch({ kind: 'held', residual: place.hold(effect.residual) });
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

const createFollow = (lastNo: number, place: Place): Driver<FollowState, FollowEvent> =>
  createDriver<FollowState, FollowEvent, FollowEffect>(initialFollow(lastNo), {
    transition,
    fx,
    issued: ISSUED,
    run: (effect, dispatch) => runFollow(effect, place, dispatch),
  });

/** Calls back when the element resizes; returns the stop. A no-op where ResizeObserver is missing. */
const observeResize = (element: HTMLElement | undefined, callback: () => void): (() => void) => {
  if (element === undefined || typeof ResizeObserver === 'undefined') return () => undefined;
  const observer = new ResizeObserver(callback);
  observer.observe(element);
  return () => observer.disconnect();
};

type Measure = { readonly driver: Driver<FollowState, FollowEvent>; readonly place: Place; readonly start: RefObject<HTMLDivElement | null>; readonly lastNo: RefObject<number> };

/** Window scroll, list resizes and reader input in; the automaton decides. */
const useFollowMeasure = ({ driver, place, start, lastNo }: Measure): void => {
  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: subscribes to window scroll, list resizes and reader input (external events) and only dispatches into the follow automaton
    let lastY = window.scrollY;
    const measure = () => {
      const down = window.scrollY > lastY;
      lastY = window.scrollY;
      place.remember();
      driver.dispatch(isAtTop(start.current) ? { kind: 'seesTop', lastNo: lastNo.current } : { kind: 'leftTop', lastNo: lastNo.current, down });
    };
    const resized = () => {
      driver.dispatch(LAYOUT_CHANGED);
      measure();
    };
    const userScrolled = (event: Event) => driver.dispatch({ kind: 'userScrolled', input: readerInputOf({ type: event.type, key: event instanceof KeyboardEvent ? event.key : undefined }) });
    window.addEventListener('scroll', measure, { passive: true });
    for (const input of READER_INPUTS) window.addEventListener(input, userScrolled, { passive: true });
    const stopResize = observeResize(start.current?.parentElement ?? undefined, resized);
    measure();
    return () => {
      window.removeEventListener('scroll', measure);
      for (const input of READER_INPUTS) window.removeEventListener(input, userScrolled);
      stopResize();
    };
  }, [driver, place, start, lastNo]);
};

/** Driver of the follow automaton: measurements and the reader's presses in; scrolls and focus out. */
const useFollow = (lastNo: number, olderTop: number | undefined, hasOlder: boolean) => {
  const start = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [place] = useState(() => createPlace(list));
  const [driver] = useState(() => createFollow(lastNo, place));
  const state = useSyncExternalStore(driver.subscribe, driver.getState, driver.getState);
  // The newest loaded no as of the last commit: for leftTop events between renders and the badge's jump.
  const lastNoRef = useRef(lastNo);
  useFollowMeasure({ driver, place, start, lastNo: lastNoRef });

  useLayoutEffect(() => {
    // USEEFFECT_JUSTIFICATION: new posts are in the DOM only after this commit; the automaton decides whether to hold the reader's place before paint
    const previous = lastNoRef.current;
    lastNoRef.current = lastNo;
    if (lastNo > previous) driver.dispatch(LAYOUT_CHANGED);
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
