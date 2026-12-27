import { describe, expect, it } from 'vitest';
import { replyDepthsOf } from './reply-depth';

const depths = (posts: readonly (readonly [no: number, ...replyTo: number[]])[]) => [...replyDepthsOf(posts.map(([no, ...replyTo]) => ({ no, replyTo })))];

describe('replyDepthsOf', () => {
  it('is 1 for a post that answers nothing, and grows by 1 along a chain', () => {
    expect(depths([[1], [2, 1], [3, 2], [4]])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 1],
    ]);
  });

  it('takes the longest of several chains', () => {
    expect(depths([[1], [2, 1], [3, 2], [4, 1, 3]]).at(-1)).toEqual([4, 4]);
  });

  it('counts no answer to itself, to a later post or to one that is not there', () => {
    expect(depths([[1, 1], [2, 3], [3], [5, 4]])).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [5, 1],
    ]);
  });

  it('reads the posts by number, whatever their order', () => {
    expect(depths([[3, 2], [2, 1], [1]])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });
});
