import type { Post } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { deletedPost, no, thread, visiblePost } from '../../domain.fixture';
import type { ThreadPosts } from '../types';
import { appendPosts, pageProgress } from './thread-cache';

const post = (n: number): Post => ({ ...visiblePost, no: no(n) });
const page = (posts: readonly Post[], nextAfterNo: number | null = null, postCount = 3): ThreadPosts => ({
  thread: { ...thread, postCount },
  posts,
  nextAfterNo: nextAfterNo === null ? null : no(nextAfterNo),
});

describe('appendPosts (the pulled page goes into the cached thread)', () => {
  it('leaves an unloaded thread alone (the loader fetches it)', () => {
    expect(appendPosts(undefined, page([post(1)]))).toBeUndefined();
  });

  it('appends new posts in order and takes the newer thread row and cursor', () => {
    expect(appendPosts(page([post(1)], 9, 1), page([post(2), post(3)], null, 3))).toEqual(page([post(1), post(2), post(3)], null, 3));
  });

  it('keeps one post per no, taking the pulled version (a deletion shows)', () => {
    const removed: Post = { ...deletedPost, no: no(2) };
    expect(appendPosts(page([post(1), post(2)]), page([removed, post(3)]))).toEqual(page([post(1), removed, post(3)]));
  });

  it('sorts by no when a page overlaps the cache out of order', () => {
    expect(appendPosts(page([post(3)]), page([post(1), post(2)]))?.posts.map((p) => p.no)).toEqual([1, 2, 3]);
  });
});

describe('pageProgress (the `pulled` event for the stream automaton)', () => {
  it.each<{ name: string; page: ThreadPosts; expected: ReturnType<typeof pageProgress> }>([
    { name: 'an empty page has no lastNo', page: page([]), expected: { hasMore: false } },
    { name: 'the last post sets lastNo', page: page([post(4), post(5)]), expected: { lastNo: 5, hasMore: false } },
    { name: 'a cut page has more', page: page([post(4)], 4), expected: { lastNo: 4, hasMore: true } },
  ])('$name', ({ page: p, expected }) => {
    expect(pageProgress(p)).toEqual(expected);
  });
});
