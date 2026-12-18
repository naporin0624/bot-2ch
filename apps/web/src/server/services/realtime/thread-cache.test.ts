import type { Post } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { no, thread, visiblePost } from '../../domain.fixture';
import type { ThreadPosts } from '../types';
import { pageProgress } from './thread-cache';

const post = (n: number): Post => ({ ...visiblePost, no: no(n) });
const page = (posts: readonly Post[], nextAfterNo: number | null = null, postCount = 3): ThreadPosts => ({
  thread: { ...thread, postCount },
  posts,
  nextAfterNo: nextAfterNo === null ? null : no(nextAfterNo),
  nextBeforeNo: null,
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
