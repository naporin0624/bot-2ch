import { describe, expect, it } from 'vitest';
import { type DriftPost, driftOf, measurePosts } from './thread-drift';

const post = (no: number, replyTo: readonly number[] = [], rest: Partial<DriftPost> = {}): DriftPost => ({ no, replyTo, createdAt: no * 1000, chars: 10 * no, author: 1, ...rest });

describe('measurePosts', () => {
  it('leaves post 1 out, and still counts it in the chains', () => {
    expect(measurePosts([post(1), post(2, [1])], undefined).map(({ no, depth }) => [no, depth])).toEqual([[2, 2]]);
  });

  it('tells an answer to one of the 2 posts before it, over the gap a deleted post leaves', () => {
    const measured = measurePosts([post(1), post(2), post(5, [1]), post(6, [1]), post(7, [2, 5]), post(8)], undefined);
    expect(measured.map(({ no, answersRecent }) => [no, answersRecent])).toEqual([
      [2, false],
      [5, true],
      [6, false],
      [7, true],
      [8, false],
    ]);
  });

  it('reads the posts by number, whatever their order', () => {
    expect(measurePosts([post(4, [3]), post(3, [1]), post(2), post(1)], undefined).map(({ no, depth, answersRecent }) => [no, depth, answersRecent])).toEqual([
      [2, 1, false],
      [3, 2, true],
      [4, 3, true],
    ]);
  });

  it('tells a post at 90% of the limit or more, only where there is one', () => {
    const posts = [post(1), post(2, [], { chars: 224 }), post(3, [], { chars: 225 })];
    expect(measurePosts(posts, 250).map(({ nearLimit }) => nearLimit)).toEqual([false, true]);
    expect(measurePosts(posts, undefined).map(({ nearLimit }) => nearLimit)).toEqual([undefined, undefined]);
  });
});

describe('driftOf', () => {
  const measured = measurePosts([post(1), post(2, [1]), post(3, [2], { author: 2 }), post(4, [3], { author: 2 }), post(5, [4]), post(6, [5]), post(7, [], { author: 3 })], 65);

  it('sums up the posts', () => {
    expect(driftOf(measured, 2)).toEqual({
      posts: 6,
      authors: 3,
      postsPerDay: 3,
      medianDepth: 3.5,
      maxDepth: 6,
      deepShare: 1 / 6,
      answersRecentShare: 5 / 6,
      medianChars: 45,
      p90Chars: 70,
      nearLimitShare: 2 / 6,
    });
  });

  it('gives the share near a limit of the posts that have one', () => {
    expect(driftOf([...measured, ...measurePosts([post(1), post(2)], undefined)], 1).nearLimitShare).toBe(2 / 6);
  });

  it('has no share, median or rate of nothing', () => {
    expect(driftOf([], 0)).toEqual({ posts: 0, authors: 0 });
  });
});
