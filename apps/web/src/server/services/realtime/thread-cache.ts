import type { Post } from '@bot-2ch/domain/model';
import type { ThreadPosts } from '../types';

// useThreadStream's cache update: GET /api/threads/:id/posts?after=lastSeenNo → setQueryData (append).

const byNo = (a: Post, b: Post): number => a.no - b.no;

/** Merges a pulled page into the cached thread: one post per no (the pulled one wins), sorted by no. */
export const appendPosts = (cached: ThreadPosts | undefined, page: ThreadPosts): ThreadPosts | undefined => {
  if (cached === undefined) return undefined;
  const pulled = new Set<number>(page.posts.map((post) => post.no));
  const posts = [...cached.posts.filter((post) => !pulled.has(post.no)), ...page.posts].toSorted(byNo);
  return { thread: page.thread, posts, nextAfterNo: page.nextAfterNo };
};

/** What a page tells the stream automaton: the highest no in it, and whether the server cut it. */
export const pageProgress = (page: ThreadPosts): { readonly lastNo?: number; readonly hasMore: boolean } => {
  const last = page.posts.at(-1);
  const hasMore = page.nextAfterNo !== null;
  return last === undefined ? { hasMore } : { lastNo: last.no, hasMore };
};
