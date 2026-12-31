import type { ShownPost, Thread, ThreadID } from '@bot-2ch/domain/model';
import { type QueryClient, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from 'react-aria-components';
import { useApiClient } from '../../api/api-context';
import { type ApiClient, POSTS_PAGE_SIZE, readPosts } from '../../api/client';
import { postQueryKey, threadPostsQueryOptions } from '../../api/queries';
import { MAX_RENDER_CHARS } from '@bot-2ch/domain/markdown-policy';
import { type Driver, createDriver } from '../../automaton/driver';
import { countOf, noRange } from '../../format';
import { ThreadModeration } from '../../moderation/thread-moderation';
import { useThreadStream } from '../../realtime-port';
import { useViewPolicy } from '../../share/view-policy';
import { postElementID, postNoOfHash } from '../../markdown/reply-anchor';
import {
  type Gap,
  type ThreadPostsData,
  endOf,
  gapsOf,
  firstLoadedAfter,
  flattenPosts,
  highlightAllowances,
  insertPage,
  latestThread,
  postPlace,
  rangeWindow,
  threadItems,
  threadPostsKey,
  withKnownDeletions,
} from '../cache';
import { type FollowEffect, type FollowEvent, type FollowGap, type FollowState, type JumpAlign, fx, initialFollow, readerInputOf, seenNoOf, transition, unreadCount } from '../follow';
import * as paging from '../paging';
import { BackButton, FloatingActions } from '../floating-actions';
import { LinkNoticeProvider } from '../link-notice';
import { PostItem } from '../post-item';
import { ReadingProgress } from '../reading-progress';
import { ReplyAnchor } from '../reply-anchor';
import { useShareControl } from '../share-control';
import { ThreadProvider } from '../thread-context';
import { ThreadDigest } from '../thread-digest';
import { ThreadBar } from '../thread-bar';
import { ThreadKind } from '../thread-kind';
import { ThreadOrigin } from '../thread-origin';
import { ThreadRules } from '../thread-rules';
import { TITLE_ID } from '../thread-bar/title-passed';
import { type Place, createPlace } from './place';
import * as styles from './styles.css';

/** The end sentinel within this many pixels of the viewport bottom counts as "at the end". */
const AT_END_PX = 48;
/** A gap marker this far below the viewport starts its forward read, so the next page is there by the time it shows. */
const AUTO_READ_MARGIN = '0px 0px 600px 0px';
const ISSUED: FollowEvent = { kind: 'issued' };
const LAYOUT_CHANGED: FollowEvent = { kind: 'layoutChanged' };
const POSTS_ARRIVED: FollowEvent = { kind: 'postsArrived' };
const SCROLL_SETTLED: FollowEvent = { kind: 'scrollSettled' };
/** Reader input: a scroll after one of these is the reader's, not ours (ours go both ways). */
const READER_INPUTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

const isAtEnd = (end: HTMLElement | null): boolean => end !== null && end.getBoundingClientRect().bottom <= window.innerHeight + AT_END_PX;

const scrollBehavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

/** What the range reads need from the view: the cache entry and the thread's end the page opened with. */
type RangeSource = { readonly queryClient: QueryClient; readonly client: ApiClient; readonly threadID: ThreadID; readonly start: number };

/** Turns a request into a read from what is loaded now, and writes the page into the cache; true when done. */
const readRange = async (source: RangeSource, request: paging.RangeRequest): Promise<void> => {
  const key = threadPostsKey(source.threadID);
  const cached = source.queryClient.getQueryData<ThreadPostsData>(key);
  if (cached === undefined) return;
  const window = rangeWindow(request, flattenPosts(cached), endOf(cached, source.start));
  if (window === undefined) return;
  const read = await readPosts(source.client, source.threadID, window, MAX_RENDER_CHARS);
  const page = withKnownDeletions(read, (no) => source.queryClient.getQueryData<ShownPost>(postQueryKey(source.threadID, no)));
  source.queryClient.setQueryData<ThreadPostsData>(key, (data) => (data === undefined ? data : insertPage(data, page, window)));
};

type Drivers = { readonly follow: Driver<FollowState, FollowEvent>; readonly paging: Driver<paging.PagingState, paging.PagingEvent> };

/** The read failed and no queued press took over: the follow automaton drops what waited on it. */
const failedEvent = (request: paging.RangeRequest): FollowEvent => {
  switch (request.kind) {
    case 'forward':
    case 'backward':
      return { kind: 'gapFailed' };
    case 'latest':
      return { kind: 'latestFailed' };
    case 'post':
      return { kind: 'postFailed' };
    default: {
      const _exhaustive: never = request;
      return _exhaustive;
    }
  }
};

const fetchRange = async (source: RangeSource, drivers: Drivers, request: paging.RangeRequest): Promise<void> => {
  try {
    await readRange(source, request);
    drivers.paging.dispatch({ kind: 'loaded' });
  } catch (error) {
    console.error('[thread] range read', error);
    drivers.paging.dispatch({ kind: 'failed' });
  }
};

const runPaging = (effect: paging.PagingEffect, source: RangeSource, drivers: Drivers): void => {
  switch (effect.kind) {
    case 'fetch':
      // The driver's run is synchronous; fetchRange handles its own failure.
      void fetchRange(source, drivers, effect.request);
      return;
    case 'reportFailure':
      drivers.follow.dispatch(failedEvent(effect.request));
      return;
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

type ReadEffect = Extract<FollowEffect, { kind: 'loadLatest' | 'loadPost' | 'readForward' }>;

/** The follow automaton's read as a paging request: the reader's (Latest, a jump), or one it makes by itself. */
const readRequestOf = (effect: ReadEffect): paging.PagingEvent => {
  switch (effect.kind) {
    case 'loadLatest':
      return { kind: 'requested', request: { kind: 'latest' }, origin: 'reader' };
    case 'loadPost':
      return { kind: 'requested', request: { kind: 'post', no: effect.no }, origin: 'reader' };
    case 'readForward':
      return { kind: 'requested', request: { kind: 'forward', to: effect.to }, origin: 'auto' };
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

const READ_EFFECTS: ReadonlySet<FollowEffect['kind']> = new Set(['loadLatest', 'loadPost', 'readForward']);

const isReadEffect = (effect: FollowEffect): effect is ReadEffect => READ_EFFECTS.has(effect.kind);

const scrollToPost = ({ no, motion }: Extract<FollowEffect, { kind: 'scrollToPost' }>, place: Place): void => {
  document.getElementById(postElementID(no))?.scrollIntoView({ block: 'start', behavior: motion === 'smooth' ? scrollBehavior() : 'instant' });
  // An instant move is over before its scroll event: posts arriving in between must hold the new place, not the old one.
  if (motion === 'instant') place.remember();
};

const scrollToTop = (place: Place): void => {
  window.scrollTo({ top: 0, behavior: 'instant' });
  place.remember();
};

const runFollow = (effect: FollowEffect, place: Place, end: RefObject<HTMLElement | null>, drivers: Drivers): void => {
  if (isReadEffect(effect)) {
    drivers.paging.dispatch(readRequestOf(effect));
    return;
  }
  switch (effect.kind) {
    case 'scrollToEnd':
      end.current?.scrollIntoView({ block: 'end', behavior: scrollBehavior() });
      return;
    case 'scrollToPost':
      scrollToPost(effect, place);
      return;
    case 'scrollToTop':
      scrollToTop(place);
      return;
    case 'holdPosition':
      drivers.follow.dispatch({ kind: 'held', residual: place.hold(effect.residual) });
      return;
    case 'focusPost':
      // The pressed control is gone (or asked for this post): the reader goes on from it. Our scroll does the moving.
      document.getElementById(postElementID(effect.no))?.focus({ preventScroll: true });
      return;
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

/** Both automata of the view: follow (scroll, hold, badge, focus) and paging (range reads); each one's effects may dispatch into the other. */
const createDrivers = (start: number, place: Place, end: RefObject<HTMLElement | null>, source: RangeSource): Drivers => {
  const drivers: Drivers = {
    follow: createDriver<FollowState, FollowEvent, FollowEffect>(initialFollow(start), {
      transition,
      fx,
      issued: ISSUED,
      run: (effect) => runFollow(effect, place, end, drivers),
    }),
    paging: createDriver<paging.PagingState, paging.PagingEvent, paging.PagingEffect>(paging.initialPaging, {
      transition: paging.transition,
      fx: paging.fx,
      issued: { kind: 'issued' },
      run: (effect) => runPaging(effect, source, drivers),
    }),
  };
  return drivers;
};

/** Calls back when the element resizes; returns the stop. A no-op where ResizeObserver is missing. */
const observeResize = (element: HTMLElement | undefined, callback: () => void): (() => void) => {
  if (element === undefined || typeof ResizeObserver === 'undefined') return () => undefined;
  const observer = new ResizeObserver(callback);
  observer.observe(element);
  return () => observer.disconnect();
};

/** The latest values the window listeners read between renders. */
type Latest = { readonly posts: readonly ShownPost[]; readonly lastNo: number; readonly end: number; readonly newestLoaded: boolean; readonly gaps: readonly FollowGap[] };

type Measure = { readonly driver: Driver<FollowState, FollowEvent>; readonly place: Place; readonly end: RefObject<HTMLDivElement | null>; readonly latest: RefObject<Latest> };

/** Window scroll, list resizes and reader input in; the automaton decides. */
const useFollowMeasure = ({ driver, place, end, latest }: Measure): void => {
  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: subscribes to window scroll, scrollend, list resizes and reader input (external events) and only dispatches into the follow automaton
    let lastY = window.scrollY;
    const measure = () => {
      const up = window.scrollY < lastY;
      lastY = window.scrollY;
      place.remember();
      const atEnd = latest.current.newestLoaded && isAtEnd(end.current);
      driver.dispatch(atEnd ? { kind: 'seesEnd' } : { kind: 'leftEnd', lastNo: latest.current.end, up });
    };
    const resized = () => {
      driver.dispatch(LAYOUT_CHANGED);
      measure();
    };
    const settled = () => driver.dispatch(SCROLL_SETTLED);
    const userScrolled = (event: Event) => driver.dispatch({ kind: 'userScrolled', input: readerInputOf({ type: event.type, key: event instanceof KeyboardEvent ? event.key : undefined }) });
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('scrollend', settled, { passive: true });
    for (const input of READER_INPUTS) window.addEventListener(input, userScrolled, { passive: true });
    const stopResize = observeResize(end.current?.parentElement ?? undefined, resized);
    measure();
    return () => {
      window.removeEventListener('scroll', measure);
      window.removeEventListener('scrollend', settled);
      for (const input of READER_INPUTS) window.removeEventListener(input, userScrolled);
      stopResize();
    };
  }, [driver, place, end, latest]);
};

type Commit = { readonly lastNo: number; readonly count: number; readonly newestLoaded: boolean; readonly gapsKey: string };

const gapsKeyOf = (gaps: readonly FollowGap[]): string => gaps.map((gap) => `${gap.from}-${gap.to}`).join(',');

/**
 * After each commit, before paint: what changed in the list, as events (posts at the end, a range inserted, the
 * newest loaded, the gaps, the loaded posts).
 */
const commitEvents = (previous: Commit, next: Commit, gaps: readonly FollowGap[], posts: readonly ShownPost[]): readonly FollowEvent[] => [
  ...(next.lastNo > previous.lastNo ? [POSTS_ARRIVED] : next.count === previous.count ? [] : [LAYOUT_CHANGED]),
  ...(next.newestLoaded && !previous.newestLoaded ? [{ kind: 'latestShown', lastNo: next.lastNo } as const] : []),
  ...(next.gapsKey === previous.gapsKey ? [] : [{ kind: 'gapsShown', gaps } as const]),
  ...(next.count === previous.count ? [] : [{ kind: 'postsShown', nos: posts.map((post) => post.no) } as const]),
];

type FollowInput = { readonly start: number; readonly posts: readonly ShownPost[]; readonly end: number; readonly gaps: readonly FollowGap[]; readonly source: RangeSource };

/** After each commit, before paint, tells the follow automaton what changed in the list; keeps `latest` for the listeners. */
const useCommits = (driver: Driver<FollowState, FollowEvent>, { posts, end, gaps }: Pick<FollowInput, 'posts' | 'end' | 'gaps'>): RefObject<Latest> => {
  const lastNo = posts.at(-1)?.no ?? 0;
  const newestLoaded = lastNo >= end;
  const latest = useRef<Latest>({ posts, lastNo, end, newestLoaded, gaps });
  const committed = useRef<Commit>({ lastNo, count: posts.length, newestLoaded, gapsKey: gapsKeyOf(gaps) });
  useLayoutEffect(() => {
    // USEEFFECT_JUSTIFICATION: posts and gap pages are in the DOM only after this commit; the automaton decides before paint whether to follow, hold or move focus
    const now = posts.at(-1)?.no ?? 0;
    latest.current = { posts, lastNo: now, end, newestLoaded: now >= end, gaps };
    const next: Commit = { lastNo: now, count: posts.length, newestLoaded: now >= end, gapsKey: gapsKeyOf(gaps) };
    const events = commitEvents(committed.current, next, gaps, posts);
    committed.current = next;
    for (const event of events) driver.dispatch(event);
  }, [driver, posts, end, gaps]);
  return latest;
};

/** The reader's presses: the badge, Latest, the gap buttons (or a gap marker coming into view) and a jump to a post. */
const usePresses = (drivers: Drivers, latest: RefObject<Latest>, posts: readonly ShownPost[], seen: number | undefined) => {
  const jumpUnread = useCallback(() => {
    const now = latest.current;
    drivers.follow.dispatch({ kind: 'jumpUnread', no: firstLoadedAfter(posts, seen ?? now.end) ?? now.lastNo, lastNo: now.end });
  }, [drivers, latest, posts, seen]);
  const jumpLatest = useCallback(() => drivers.follow.dispatch({ kind: 'jumpLatest', lastNo: latest.current.end, loaded: latest.current.newestLoaded }), [drivers, latest]);
  const readGap = useCallback(
    (gap: Gap, request: paging.RangeRequest) => {
      drivers.follow.dispatch({ kind: 'gapRequested', from: gap.from, to: gap.to });
      drivers.paging.dispatch({ kind: 'requested', request, origin: 'reader' });
    },
    [drivers],
  );
  /** The marker at `index` came near the viewport; the follow automaton decides whether to read on. */
  const approachGap = useCallback(
    (index: number, fromBelow: boolean) => {
      const gap = latest.current.gaps[index];
      if (gap !== undefined) drivers.follow.dispatch({ kind: 'gapApproached', to: gap.to, fromBelow });
    },
    [drivers, latest],
  );
  const jumpTo = useCallback(
    (no: number, align: JumpAlign) => {
      const now = latest.current;
      drivers.follow.dispatch({ kind: 'jumpPost', no, align, lastNo: now.end, where: postPlace(now.posts, now.end, no) });
    },
    [drivers, latest],
  );
  const jumpToPost = useCallback((no: number) => jumpTo(no, 'post'), [jumpTo]);
  const jumpToTop = useCallback(() => jumpTo(1, 'page'), [jumpTo]);
  return { jumpUnread, jumpLatest, readGap, approachGap, jumpToPost, jumpToTop };
};

/** A link to a post from outside (`#res-N`) moves there once the view is up, reading the post or waiting for its arrival first if needed. */
const useHashJump = (jumpToPost: (no: number) => void): void => {
  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: reads the location hash (an external value) once after hydration and only dispatches into the follow automaton
    const no = postNoOfHash(window.location.hash);
    if (no !== undefined) jumpToPost(no);
  }, [jumpToPost]);
};

/** Driver of the view's automata: measurements, commits and the reader's presses in; scrolls, focus and range reads out. */
const useThreadDrivers = ({ start, posts, end, gaps, source }: FollowInput) => {
  const endRef = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [place] = useState(() => createPlace(list));
  const [drivers] = useState(() => createDrivers(start, place, endRef, source));
  const follow = useSyncExternalStore(drivers.follow.subscribe, drivers.follow.getState, drivers.follow.getState);
  const pagingState = useSyncExternalStore(drivers.paging.subscribe, drivers.paging.getState, drivers.paging.getState);
  const latest = useCommits(drivers.follow, { posts, end, gaps });
  useFollowMeasure({ driver: drivers.follow, place, end: endRef, latest });
  const { jumpUnread, jumpLatest, readGap, approachGap, jumpToPost, jumpToTop } = usePresses(drivers, latest, posts, seenNoOf(follow));
  useHashJump(jumpToPost);
  const awaitingLatest = follow.kind === 'reading' && follow.jump.kind === 'awaitingLatest';
  return { endRef, list, unread: unreadCount(follow, end), awaitingLatest, paging: pagingState, jumpUnread, jumpLatest, readGap, approachGap, jumpToPost, jumpToTop, keepPlace: place.remember };
};

const ThreadNotice = ({ thread }: { readonly thread: Thread }) => {
  switch (thread.state.kind) {
    case 'open':
      return null;
    case 'full':
      return (
        <p className={styles.notice} lang="en">
          This thread reached 1000 posts and is closed.
        </p>
      );
    case 'archived':
      return (
        <p className={styles.notice} lang="en">
          This thread is archived.
        </p>
      );
    case 'deleted':
      return (
        <p className={styles.notice} lang="en">
          This thread was deleted.
        </p>
      );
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
      <Button className={styles.badge} onPress={onJump} lang="en">
        <span aria-hidden="true">▼ </span>
        {countOf(unread, 'new post')}
      </Button>
    ) : null}
  </div>
);

/** The header's notice for a failed read of Latest or of a jump (a gap's read says so at its marker). */
const headerFailure = (request: paging.RangeRequest | undefined): string => {
  switch (request?.kind) {
    case 'latest':
      return 'Could not load the latest posts. Press again.';
    case 'post':
      return `Could not load post ${request.no}.`;
    case 'forward':
    case 'backward':
    case undefined:
      return '';
    default: {
      const _exhaustive: never = request;
      return _exhaustive;
    }
  }
};

const sameRequest = (a: paging.RangeRequest | undefined, b: paging.RangeRequest): boolean => JSON.stringify(a) === JSON.stringify(b);

type GapMarkerProps = {
  readonly index: number;
  readonly gap: Gap;
  readonly state: paging.PagingState;
  readonly onRead: (gap: Gap, request: paging.RangeRequest) => void;
  readonly onApproach: (index: number, fromBelow: boolean) => void;
};

/**
 * Reports when the marker's top comes near the viewport, and whether it came from below. One observer per marker for
 * its lifetime: a new one would report a marker already on screen after every commit.
 */
const useApproach = (index: number, onApproach: GapMarkerProps['onApproach']): RefObject<HTMLDivElement | null> => {
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: observes the marker's intersection with the viewport (an external event) and only dispatches into the follow automaton
    const target = top.current;
    if (target === null || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const near = entries.find((entry) => entry.isIntersecting);
        // From below: the top shows in the lower half or the band (a reader coming up from the tail sees it at the top edge).
        if (near !== undefined) onApproach(index, near.boundingClientRect.top >= window.innerHeight / 2);
      },
      { rootMargin: AUTO_READ_MARGIN },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [index, onApproach]);
  return top;
};

/** Posts not loaded between two ranges (2ch's 次100 / 前100): read the next page forward or the previous one backward. */
const GapMarker = ({ index, gap, state, onRead, onApproach }: GapMarkerProps) => {
  const top = useApproach(index, onApproach);
  const forward = useMemo<paging.RangeRequest>(() => ({ kind: 'forward', to: gap.to }), [gap.to]);
  const backward = useMemo<paging.RangeRequest>(() => ({ kind: 'backward', from: gap.from }), [gap.from]);
  const forwardTo = Math.min(gap.from + POSTS_PAGE_SIZE - 1, gap.to);
  const backwardFrom = Math.max(gap.to - POSTS_PAGE_SIZE + 1, gap.from);
  const loading = paging.loadingRequest(state);
  const failed = paging.failedRequest(state);
  const failedHere = sameRequest(failed, forward) || sameRequest(failed, backward);
  const readForward = useCallback(() => onRead(gap, forward), [gap, forward, onRead]);
  const readBackward = useCallback(() => onRead(gap, backward), [gap, backward, onRead]);
  return (
    <li className={styles.gap} data-gap="">
      <div ref={top} className={styles.gapTop} />
      <p className={styles.gapText} lang="en">
        {countOf(gap.to - gap.from + 1, 'post')} not loaded: {noRange(gap.from, gap.to)}
      </p>
      <div className={styles.gapActions} lang="en">
        <Button className={styles.gapButton} onPress={readForward} isPending={sameRequest(loading, forward)}>
          Read {noRange(gap.from, forwardTo)}
        </Button>
        {forwardTo < gap.to ? (
          <Button className={styles.gapButton} onPress={readBackward} isPending={sameRequest(loading, backward)}>
            Read {noRange(backwardFrom, gap.to)}
          </Button>
        ) : null}
      </div>
      <output className={styles.gapStatus} lang="en">
        {failedHere ? 'Could not load. Press again.' : ''}
      </output>
    </li>
  );
};

/** The bar with the public link control: its own component, so the share page never reads the share status. */
const PublishableBar = ({ threadID, title }: { readonly threadID: ThreadID; readonly title: string }) => <ThreadBar title={title} control={useShareControl(threadID)} />;

type ThreadHeaderProps = {
  readonly threadID: ThreadID;
  readonly thread: Thread | undefined;
  readonly paging: paging.PagingState;
};

/** The bar, then the title, the thread's state, and a failed read of Latest or a jump. The bar is outside the header: it stays for the whole article. */
const ThreadHeader = ({ threadID, thread, paging: pagingState }: ThreadHeaderProps) => {
  const { publishControls } = useViewPolicy();
  const title = thread?.title ?? '';
  return (
    <>
      {publishControls ? (
        // Keyed by the thread: the control's automaton holds the share of one thread.
        <PublishableBar key={threadID} threadID={threadID} title={title} />
      ) : (
        <ThreadBar title={title} />
      )}
      <header className={styles.header}>
        <h1 className={styles.title} id={TITLE_ID}>
          {title}
        </h1>
        {thread?.branchedFrom === undefined ? null : <ThreadOrigin post={thread.branchedFrom} />}
        {thread === undefined ? null : <ThreadNotice thread={thread} />}
        {thread?.rules === undefined ? null : (
          <>
            <ThreadKind rules={thread.rules} />
            <ThreadRules rules={thread.rules} />
          </>
        )}
        <output className={styles.headerStatus} lang="en">
          {headerFailure(paging.failedRequest(pagingState))}
        </output>
      </header>
    </>
  );
};

/** Follows the thread's new posts (the stream writes them into the view's cache); draws nothing. */
const ThreadStream = ({ threadID, start }: { readonly threadID: ThreadID; readonly start: number }) => {
  useThreadStream(threadID, start);
  return null;
};

/** A thread (design spec §9): oldest post first from >>1, gaps read on request or while scrolling down, new posts followed at the end or counted. */
export const ThreadView = ({ threadID }: { readonly threadID: ThreadID }) => {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { data } = useSuspenseQuery(threadPostsQueryOptions(client, threadID));
  // The thread's end when the page opened: the stream pulls everything after it, and the badge counts from it.
  const [start] = useState(() => endOf(data, latestThread(data)?.postCount ?? 0));
  const { live, digest } = useViewPolicy();
  const end = endOf(data, start);
  const posts = useMemo(() => flattenPosts(data), [data]);
  const items = useMemo(() => threadItems(posts, end), [posts, end]);
  const gaps = useMemo(() => gapsOf(items), [items]);
  const allowances = useMemo(() => highlightAllowances(data), [data]);
  const thread = latestThread(data);
  const [source] = useState<RangeSource>(() => ({ queryClient, client, threadID, start }));
  const view = useThreadDrivers({ start, posts, end, gaps, source });

  return (
    <ThreadProvider threadID={threadID} jumpToPost={view.jumpToPost}>
      {live ? <ThreadStream threadID={threadID} start={start} /> : null}
      <LinkNoticeProvider>
        <ThreadModeration threadID={threadID} thread={thread}>
          <article className={styles.root} aria-labelledby={TITLE_ID} data-scroll-anchoring="manual">
            <ReadingProgress list={view.list} total={end} />
            {thread === undefined ? null : <BackButton board={thread.board} />}
            <FloatingActions awaitingLatest={view.awaitingLatest} onLatest={view.jumpLatest} onTop={view.jumpToTop} />
            <ThreadHeader threadID={threadID} thread={thread} paging={view.paging} />
            {digest ? <ThreadDigest threadID={threadID} end={end} onGrow={view.keepPlace} /> : null}
            <ol ref={view.list} className={styles.posts}>
              {items.map((item) =>
                item.kind === 'post' ? (
                  // Positions by post no: the gap markers between would shift the list's own count (51st of 52).
                  <li key={item.post.no} className={styles.post} aria-posinset={item.post.no} aria-setsize={end}>
                    <PostItem threadID={threadID} post={item.post} anchor={ReplyAnchor} variant="list" highlightChars={allowances.get(item.post.no) ?? 0} />
                  </li>
                ) : (
                  // Keyed by its place among the gaps: a read moves `from` or `to`, and the focused button stays the same element.
                  <GapMarker key={`gap-${gaps.indexOf(item)}`} index={gaps.indexOf(item)} gap={item} state={view.paging} onRead={view.readGap} onApproach={view.approachGap} />
                ),
              )}
            </ol>
            <div ref={view.endRef} className={styles.end} />
            {/* Without live updates nothing arrives to count; a read of Latest is not news. */}
            {live ? <NewPostsBadge unread={view.unread} onJump={view.jumpUnread} /> : null}
          </article>
        </ThreadModeration>
      </LinkNoticeProvider>
    </ThreadProvider>
  );
};

export const ThreadSkeleton = () => (
  <div className={styles.root} aria-busy="true">
    <p className={styles.notice} lang="en">
      Loading the thread…
    </p>
  </div>
);
