import type { BoardSlug, ShownPost, PostBody, PostNo, Thread, ThreadID } from '@bot-2ch/domain/model';
import type { InfiniteData } from '@tanstack/react-query';
import type { ShownThreadPosts } from '../../server/services/types';
import type { PostsWindow } from '../api/client';
import { codeCharsBound, pageAllowances } from '../markdown/highlight/page-budget';
import type { RangeRequest } from './paging';

// The thread view's cache entry (the contract with the realtime stream), keyed by threadPostsKey(threadID): the
// head page read from >>1, then each range read (gaps, Latest) as a page of its own (insertPage). useThreadStream
// merges pulls into the page holding the newest post (appendPosts); replacePost follows a postDeleted signal.

export type ThreadPostsData = InfiniteData<ShownThreadPosts, PostsWindow>;

/** What the list shows: the loaded posts in order, and a marker for each run of posts not loaded. */
export type ThreadItem = { readonly kind: 'post'; readonly post: ShownPost } | { readonly kind: 'gap'; readonly from: number; readonly to: number };

export const threadPostsKey = (threadID: ThreadID) => ['thread', threadID, 'posts'] as const;

/** Every loaded post once, oldest first. */
export const flattenPosts = (data: ThreadPostsData): readonly ShownPost[] => {
  const byNo = new Map(data.pages.flatMap((page) => page.posts).map((post) => [post.no, post]));
  return [...byNo.values()].toSorted((a, b) => a.no - b.no);
};

const gap = (from: number, to: number): readonly ThreadItem[] => (from <= to ? [{ kind: 'gap', from, to }] : []);

/** Posts (oldest first) and a gap marker for every missing run in 1..end; range reads return deleted posts too. */
export const threadItems = (posts: readonly ShownPost[], end: number): readonly ThreadItem[] => {
  const items = posts.flatMap((post, index) => [...gap((posts[index - 1]?.no ?? 0) + 1, post.no - 1), { kind: 'post', post } as const]);
  return [...items, ...gap((posts.at(-1)?.no ?? 0) + 1, end)];
};

export type Gap = Extract<ThreadItem, { kind: 'gap' }>;

/** The gap markers among the items. */
export const gapsOf = (items: readonly ThreadItem[]): readonly Gap[] => items.filter((item): item is Gap => item.kind === 'gap');

const gapHolding = (posts: readonly ShownPost[], end: number, no: number): Gap | undefined => gapsOf(threadItems(posts, end)).find((found) => found.from <= no && no <= found.to);

const forwardWindow = (found: Gap): PostsWindow => (found.from === 1 ? { kind: 'head' } : { kind: 'after', after: (found.from - 1) as PostNo, until: found.to as PostNo });

/** From post `no` to its gap's end (`no` is in the gap): the jump's read starts at its post, not at the gap's start. */
const postWindow = (found: Gap, no: number): PostsWindow => (no === 1 ? { kind: 'head' } : { kind: 'after', after: (no - 1) as PostNo, until: found.to as PostNo });

const backwardWindow = (found: Gap, end: number): PostsWindow => (found.to === end ? { kind: 'tail' } : { kind: 'before', before: (found.to + 1) as PostNo });

/** The read a paging request makes now, from what is loaded; undefined when its gap is gone. */
export const rangeWindow = (request: RangeRequest, posts: readonly ShownPost[], end: number): PostsWindow | undefined => {
  switch (request.kind) {
    case 'forward': {
      const found = gapHolding(posts, end, request.to);
      return found === undefined ? undefined : forwardWindow(found);
    }
    case 'backward': {
      const found = gapHolding(posts, end, request.from);
      return found === undefined ? undefined : backwardWindow(found, end);
    }
    case 'latest':
      return { kind: 'tail' };
    case 'post': {
      const found = gapHolding(posts, end, request.no);
      return found === undefined ? undefined : postWindow(found, request.no);
    }
    default: {
      const _exhaustive: never = request;
      return _exhaustive;
    }
  }
};

export type PostPlace = 'loaded' | 'gap' | 'later' | 'absent';

/** Where post `no` is now: loaded, in a gap marker, past the end this page knows (a pull may still bring it), or nowhere. */
export const postPlace = (posts: readonly ShownPost[], end: number, no: number): PostPlace => {
  if (no < 1) return 'absent';
  if (no > end) return 'later';
  return posts.some((post) => post.no === no) ? 'loaded' : 'gap';
};

/** A read can answer after a deletion it does not know of: a post the page already read as deleted stays deleted. */
export const withKnownDeletions = (page: ShownThreadPosts, known: (no: PostNo) => ShownPost | undefined): ShownThreadPosts => ({
  ...page,
  posts: page.posts.map((post) => {
    const read = known(post.no);
    return read?.state.kind === 'deleted' ? read : post;
  }),
});

/** Adds a range read as a page of its own (each page keeps its own highlight budget). */
export const insertPage = (data: ThreadPostsData, page: ShownThreadPosts, window: PostsWindow): ThreadPostsData => ({ pages: [...data.pages, page], pageParams: [...data.pageParams, window] });

/** The first loaded post after `no` (the badge's first unread). */
export const firstLoadedAfter = (posts: readonly ShownPost[], no: number): number | undefined => posts.find((post) => post.no > no)?.no;

const bodySource = (body: PostBody): string => {
  switch (body.kind) {
    case 'full':
      return body.markdown;
    case 'truncated':
      return body.excerpt;
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

/** What a post can highlight, counted from the markdown it shows before "Read more"; a deleted post shows none. */
const codeBoundOf = (post: ShownPost): number => {
  switch (post.state.kind) {
    case 'visible':
      return codeCharsBound(bodySource(post.state.body));
    case 'deleted':
      return 0;
    default: {
      const _exhaustive: never = post.state;
      return _exhaustive;
    }
  }
};

/**
 * Each loaded post's code highlight allowance: the page budget folded over every page on its own, oldest post first,
 * so posts arriving on top of the newest page never take the allowance of posts already shown.
 */
export const highlightAllowances = (data: ThreadPostsData): ReadonlyMap<PostNo, number> =>
  new Map(
    data.pages.flatMap((page) => {
      const oldestFirst = page.posts.toSorted((a, b) => a.no - b.no);
      const allowances = pageAllowances(oldestFirst.map(codeBoundOf));
      return oldestFirst.map((post, index) => [post.no, allowances[index] ?? 0] as const);
    }),
  );

/** A loaded post, e.g. to show a `>>N` preview without a request. */
export const findLoadedPost = (data: ThreadPostsData | undefined, no: number): ShownPost | undefined => data?.pages.flatMap((page) => page.posts).find((post) => post.no === no);

/** The highest loaded post no, 0 when nothing is loaded; the stream's initial lastSeenNo. */
export const lastLoadedNo = (data: ThreadPostsData): number => Math.max(0, ...data.pages.flatMap((page) => page.posts.map((post) => post.no)));

/** The freshest thread metadata: the page read last carries the most posts (pulls refresh every page). */
export const latestThread = (data: ThreadPostsData): Thread | undefined =>
  data.pages.reduce<Thread | undefined>((latest, page) => (latest === undefined || page.thread.postCount > latest.postCount ? page.thread : latest), undefined);

/** The thread's end: the postCount the page opened with (`start`; the stream pulls everything after it), or the newest loaded post. */
export const endOf = (data: ThreadPostsData, start: number): number => Math.max(start, lastLoadedNo(data));

const holdsNo = (page: ShownThreadPosts, no: number): boolean => page.posts.some((post) => post.no === no);

/** Adds a pulled page (`after=lastSeenNo`, ascending) below the newest post, skipping loaded posts; refreshes every page's thread. */
export const appendPosts = (data: ThreadPostsData, pulled: ShownThreadPosts): ThreadPostsData => {
  const loaded = lastLoadedNo(data);
  const fresh = pulled.posts.filter((post) => post.no > loaded);
  const holding = data.pages.findIndex((page) => holdsNo(page, loaded));
  const newest = holding === -1 ? data.pages.length - 1 : holding;
  const pages = data.pages.map((page, index) =>
    index === newest ? { thread: pulled.thread, posts: [...page.posts, ...fresh], nextAfterNo: pulled.nextAfterNo, nextBeforeNo: page.nextBeforeNo } : { ...page, thread: pulled.thread },
  );
  return pages.length === 0 ? data : { ...data, pages };
};

/** Changes post `no` where it is loaded. */
export const updatePost = (data: ThreadPostsData, no: PostNo, update: (post: ShownPost) => ShownPost): ThreadPostsData => ({
  ...data,
  pages: data.pages.map((page) => ({ ...page, posts: page.posts.map((existing) => (existing.no === no ? update(existing) : existing)) })),
});

/** Swaps a loaded post (a moderation delete, re-read with GET /api/threads/:id/posts/:no). */
export const replacePost = (data: ThreadPostsData, post: ShownPost): ThreadPostsData => updatePost(data, post.no, () => post);

/** The thread (or its board) was deleted: every page's metadata says so (latestThread reads any page), which shows the view's notice. */
export const markThreadDeleted = (data: ThreadPostsData, deletedAt: number): ThreadPostsData => {
  if (data.pages.every((page) => page.thread.state.kind === 'deleted')) return data;
  return { ...data, pages: data.pages.map((page) => ({ ...page, thread: { ...page.thread, state: { kind: 'deleted', deletedAt } } })) };
};

/** The thread moved: every page's metadata names the new board (latestThread reads any page). */
export const relocateThread = (data: ThreadPostsData, board: BoardSlug): ThreadPostsData => {
  if (data.pages.every((page) => page.thread.board === board)) return data;
  return { ...data, pages: data.pages.map((page) => ({ ...page, thread: { ...page.thread, board } })) };
};
