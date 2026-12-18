import type { ThreadPosts } from '../types';

// useThreadStream's progress: GET /api/threads/:id/posts?after=lastSeenNo tells the automaton how far it got.

/** What a page tells the stream automaton: the highest no in it, and whether the server cut it. */
export const pageProgress = (page: ThreadPosts): { readonly lastNo?: number; readonly hasMore: boolean } => {
  const last = page.posts.at(-1);
  const hasMore = page.nextAfterNo !== null;
  return last === undefined ? { hasMore } : { lastNo: last.no, hasMore };
};
