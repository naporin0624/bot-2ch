import type { Post, PostNo, Thread, ThreadID } from '@bot-2ch/domain/model';
import type { InfiniteData } from '@tanstack/react-query';
import type { ThreadPosts } from '../../server/services/types';
import type { PostsWindow } from '../api/client';

// The thread view's cache entry (the contract with the realtime stream): an infinite query keyed by
// threadPostsKey(threadID), pages of ThreadPosts in ascending order, the first read from the tail and older
// ones prepended with `before`. useThreadStream appends with appendPosts; replacePost waits for a postDeleted signal.

export type ThreadPostsData = InfiniteData<ThreadPosts>;

export const threadPostsKey = (threadID: ThreadID) => ['thread', threadID, 'posts'] as const;

/** Every loaded post once, by no. */
export const flattenPosts = (data: ThreadPostsData): readonly Post[] => {
  const byNo = new Map(data.pages.flatMap((page) => page.posts).map((post) => [post.no, post]));
  return [...byNo.values()].toSorted((a, b) => a.no - b.no);
};

/** A loaded post, e.g. to show a `>>N` preview without a request. */
export const findLoadedPost = (data: ThreadPostsData | undefined, no: number): Post | undefined => data?.pages.flatMap((page) => page.posts).find((post) => post.no === no);

/** The highest loaded post no, 0 when nothing is loaded; the stream's initial lastSeenNo. */
export const lastLoadedNo = (data: ThreadPostsData): number => Math.max(0, ...data.pages.flatMap((page) => page.posts.map((post) => post.no)));

/** The newest thread metadata the pages carry (the last page is the newest read). */
export const latestThread = (data: ThreadPostsData): Thread | undefined => data.pages.at(-1)?.thread;

/** The `before` window for the page older than `first`, or undefined at post 1. */
export const olderWindow = (first: ThreadPosts): PostsWindow | undefined => {
  const firstNo = Math.min(...first.posts.map((post) => post.no));
  return Number.isFinite(firstNo) && firstNo > 1 ? { kind: 'before', before: firstNo as PostNo } : undefined;
};

/** Appends a pulled page (`after=lastSeenNo`) to the newest page, skipping posts already loaded. */
export const appendPosts = (data: ThreadPostsData, pulled: ThreadPosts): ThreadPostsData => {
  const last = data.pages.at(-1);
  if (last === undefined) return data;
  const loaded = lastLoadedNo(data);
  const fresh = pulled.posts.filter((post) => post.no > loaded);
  const newest: ThreadPosts = { thread: pulled.thread, posts: [...last.posts, ...fresh], nextAfterNo: pulled.nextAfterNo };
  return { ...data, pages: [...data.pages.slice(0, -1), newest] };
};

/** Swaps a loaded post (a moderation delete, re-read with GET /api/threads/:id/posts/:no). */
export const replacePost = (data: ThreadPostsData, post: Post): ThreadPostsData => ({
  ...data,
  pages: data.pages.map((page) => ({ ...page, posts: page.posts.map((loaded) => (loaded.no === post.no ? post : loaded)) })),
});
