import type { Post, PostNo, Thread } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { THREAD_ID, deletedPost, thread, visiblePost } from '../../server/domain.fixture';
import type { ThreadPosts } from '../../server/services/types';
import { MAX_POST_CHARS } from '../markdown/highlight/budget';
import { MAX_PAGE_CHARS } from '../markdown/highlight/page-budget';
import { type ThreadPostsData, appendPosts, findLoadedPost, flattenPosts, highlightAllowances, lastLoadedNo, latestThread, markThreadDeleted, olderWindow, replacePost, threadPostsKey } from './cache';

const post = (no: number): Post => ({ ...visiblePost, no: no as PostNo });
const page = (...nos: number[]): ThreadPosts => ({ thread, posts: nos.map(post), nextAfterNo: null });
const data = (...pages: ThreadPosts[]): ThreadPostsData => ({ pages, pageParams: pages.map(() => ({ kind: 'tail' })) });

describe('threadPostsKey', () => {
  it('is per thread', () => {
    expect(threadPostsKey(THREAD_ID)).toEqual(['thread', THREAD_ID, 'posts']);
  });
});

describe('flattenPosts', () => {
  it('orders pages by no and drops duplicates', () => {
    expect(flattenPosts(data(page(3, 4), page(1, 2, 3))).map((p) => p.no)).toEqual([1, 2, 3, 4]);
  });
});

describe('findLoadedPost', () => {
  it('finds a post in any page, or nothing', () => {
    expect(findLoadedPost(data(page(1, 2), page(3)), 3)).toEqual(post(3));
    expect(findLoadedPost(data(page(1)), 9)).toBeUndefined();
    expect(findLoadedPost(undefined, 1)).toBeUndefined();
  });
});

describe('lastLoadedNo', () => {
  it('is the highest no, or 0 for nothing', () => {
    expect(lastLoadedNo(data(page(5, 6), page(1, 2)))).toBe(6);
    expect(lastLoadedNo(data(page()))).toBe(0);
    expect(lastLoadedNo(data())).toBe(0);
  });
});

describe('latestThread', () => {
  it('is the last page thread', () => {
    const newer = { ...thread, postCount: 9 };
    expect(latestThread(data(page(1), page(2), { ...page(3), thread: newer }))).toBe(newer);
    expect(latestThread(data())).toBeUndefined();
  });
});

describe('olderWindow', () => {
  it('asks for the posts before the first one', () => {
    expect(olderWindow(page(51, 52))).toEqual({ kind: 'before', before: 51 });
    expect(olderWindow(page(3, 2))).toEqual({ kind: 'before', before: 2 });
  });

  it('stops at post 1 and on an empty page', () => {
    expect(olderWindow(page(1, 2))).toBeUndefined();
    expect(olderWindow(page())).toBeUndefined();
  });
});

describe('appendPosts', () => {
  it('adds newer posts to the newest page and takes its thread and cursor', () => {
    const newer = { ...thread, postCount: 5 };
    const result = appendPosts(data(page(1), page(2), page(3)), { thread: newer, posts: [post(3), post(4), post(5)], nextAfterNo: 5 as PostNo });
    expect(result.pages).toEqual([page(1), page(2), { thread: newer, posts: [post(3), post(4), post(5)], nextAfterNo: 5 }]);
    expect(result.pageParams).toEqual([{ kind: 'tail' }, { kind: 'tail' }, { kind: 'tail' }]);
  });

  it('leaves an empty cache alone', () => {
    const empty = data();
    expect(appendPosts(empty, page(1))).toBe(empty);
  });
});

describe('replacePost', () => {
  it('swaps the post with the same no wherever it is', () => {
    const deleted = { ...deletedPost, no: 2 as PostNo };
    expect(replacePost(data(page(1, 2), page(3)), deleted).pages).toEqual([{ ...page(1), posts: [post(1), deleted] }, page(3)]);
  });
});

describe('highlightAllowances', () => {
  const CODE = `\`\`\`ts\n${'x'.repeat(MAX_POST_CHARS)}\n\`\`\``;
  const withBody = (no: number, body: Extract<Post['state'], { kind: 'visible' }>['body']): Post => ({ ...visiblePost, no: no as PostNo, state: { ...visiblePost.state, body } as Post['state'] });
  const full = (no: number): Post => withBody(no, { kind: 'full', markdown: CODE, chars: CODE.length });
  const truncated = (no: number): Post => withBody(no, { kind: 'truncated', excerpt: CODE, chars: 30_000 });
  const deleted = (no: number): Post => ({ ...deletedPost, no: no as PostNo });
  const pageOf = (...posts: Post[]): ThreadPosts => ({ thread, posts, nextAfterNo: null });

  it('folds a budget over each page in order, counting full bodies and excerpts, not deleted posts', () => {
    expect(MAX_PAGE_CHARS / MAX_POST_CHARS).toBe(3);
    const allowances = highlightAllowances(data(pageOf(full(1), deleted(2), truncated(3), full(4), full(5))));
    expect([...allowances]).toEqual([
      [1, MAX_POST_CHARS],
      [2, MAX_POST_CHARS],
      [3, MAX_POST_CHARS],
      [4, MAX_POST_CHARS],
      [5, 0],
    ]);
  });

  it('gives each page its own budget', () => {
    const allowances = highlightAllowances(data(pageOf(full(1), full(2), full(3)), pageOf(full(4))));
    expect(allowances.get(4 as PostNo)).toBe(MAX_POST_CHARS);
    expect(allowances.get(3 as PostNo)).toBe(MAX_POST_CHARS);
  });
});

describe('markThreadDeleted', () => {
  const stated = (state: Thread['state']): ThreadPosts => ({ thread: { ...thread, state }, posts: [], nextAfterNo: null });

  it('marks the newest thread metadata deleted, so the view shows the notice', () => {
    const marked = markThreadDeleted(data(stated({ kind: 'open' }), stated({ kind: 'full' }), stated({ kind: 'open' })), 9);

    expect(marked.pages.map((p) => p.thread.state)).toEqual([{ kind: 'open' }, { kind: 'full' }, { kind: 'deleted', deletedAt: 9 }]);
    expect(latestThread(marked)?.state).toEqual({ kind: 'deleted', deletedAt: 9 });
  });

  it('keeps a thread that is already deleted as it is', () => {
    const before = data(stated({ kind: 'deleted', deletedAt: 3 }));

    expect(markThreadDeleted(before, 9)).toBe(before);
  });

  it('leaves an empty cache alone', () => {
    const empty = data();

    expect(markThreadDeleted(empty, 9)).toBe(empty);
  });
});
