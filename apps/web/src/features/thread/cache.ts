import type { Post, PostBody, PostNo, Thread, ThreadID } from '@bot-2ch/domain/model';
import type { InfiniteData } from '@tanstack/react-query';
import type { ThreadPosts } from '../../server/services/types';
import type { PostsWindow } from '../api/client';
import { codeCharsBound, pageAllowances } from '../markdown/highlight/page-budget';

// The thread view's cache entry (the contract with the realtime stream): an infinite query keyed by
// threadPostsKey(threadID), pages of ThreadPosts newest first: pages[0] read from the tail, older ones appended
// with `before`. useThreadStream merges pulls into pages[0] (appendPosts); replacePost follows a postDeleted signal.

export type ThreadPostsData = InfiniteData<ThreadPosts>;

export const threadPostsKey = (threadID: ThreadID) => ['thread', threadID, 'posts'] as const;

/** Every loaded post once, newest first. */
export const flattenPosts = (data: ThreadPostsData): readonly Post[] => {
  const byNo = new Map(data.pages.flatMap((page) => page.posts).map((post) => [post.no, post]));
  return [...byNo.values()].toSorted((a, b) => b.no - a.no);
};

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

/** What a post can highlight, counted from the markdown it shows before "続きを読む"; a deleted post shows none. */
const codeBoundOf = (post: Post): number => {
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
export const findLoadedPost = (data: ThreadPostsData | undefined, no: number): Post | undefined => data?.pages.flatMap((page) => page.posts).find((post) => post.no === no);

/** The highest loaded post no, 0 when nothing is loaded; the stream's initial lastSeenNo. */
export const lastLoadedNo = (data: ThreadPostsData): number => Math.max(0, ...data.pages.flatMap((page) => page.posts.map((post) => post.no)));

/** The newest thread metadata the pages carry (pages[0]: the tail read, refreshed by every pull). */
export const latestThread = (data: ThreadPostsData): Thread | undefined => data.pages[0]?.thread;

/** The `before` window for the page older than `oldest`, or undefined at post 1. */
export const olderWindow = (oldest: ThreadPosts): PostsWindow | undefined => {
  const firstNo = Math.min(...oldest.posts.map((post) => post.no));
  return Number.isFinite(firstNo) && firstNo > 1 ? { kind: 'before', before: firstNo as PostNo } : undefined;
};

/** Puts a pulled page (`after=lastSeenNo`, ascending) on top of the newest page, skipping posts already loaded. */
export const appendPosts = (data: ThreadPostsData, pulled: ThreadPosts): ThreadPostsData => {
  const [first, ...older] = data.pages;
  if (first === undefined) return data;
  const loaded = lastLoadedNo(data);
  const fresh = pulled.posts.filter((post) => post.no > loaded).toSorted((a, b) => b.no - a.no);
  const newest: ThreadPosts = { thread: pulled.thread, posts: [...fresh, ...first.posts], nextAfterNo: pulled.nextAfterNo, nextBeforeNo: first.nextBeforeNo };
  return { ...data, pages: [newest, ...older] };
};

/** Swaps a loaded post (a moderation delete, re-read with GET /api/threads/:id/posts/:no). */
export const replacePost = (data: ThreadPostsData, post: Post): ThreadPostsData => ({
  ...data,
  pages: data.pages.map((page) => ({ ...page, posts: page.posts.map((loaded) => (loaded.no === post.no ? post : loaded)) })),
});

/** The newest post of the oldest page, once an older page is loaded: where "古いレスを読む" hands focus. */
export const olderPageTop = (data: ThreadPostsData): number | undefined => {
  const [, ...older] = data.pages;
  return older.at(-1)?.posts[0]?.no;
};

/** The thread (or its board) was deleted: the newest page's metadata (pages[0]) says so, which shows the view's notice. */
export const markThreadDeleted = (data: ThreadPostsData, deletedAt: number): ThreadPostsData => {
  const [newest, ...older] = data.pages;
  if (newest === undefined || newest.thread.state.kind === 'deleted') return data;
  const marked: ThreadPosts = { ...newest, thread: { ...newest.thread, state: { kind: 'deleted', deletedAt } } };
  return { ...data, pages: [marked, ...older] };
};
