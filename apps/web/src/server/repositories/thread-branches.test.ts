import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { branchedFromIn, branchesIn } from './thread-branches';

const at = (thread: string, no: number) => ({ threadID: thread as ThreadID, no: no as PostNo });
const result = (...rows: readonly (readonly [string, number, unknown])[]) =>
  ({ results: rows.map(([thread_id, no, branches]) => ({ thread_id, no, branches: JSON.stringify(branches) })) }) as unknown as D1Result;

describe('branchesIn', () => {
  it('finds the row of the post by its thread and its number', () => {
    const read = branchesIn(result(['T1', 1, []], ['T2', 2, [['X', 'b', 'x']]], ['T1', 2, [['A', 'b', 'a']]]));
    expect([read(at('T1', 2)), read(at('T1', 1)), read(at('T1', 9))]).toEqual([{ branches: { threads: [{ threadID: 'A', board: 'b', title: 'a' }], more: 0 } }, {}, {}]);
  });

  it('has nothing without a result', () => {
    expect(branchesIn(undefined)(at('T1', 1))).toEqual({});
  });
});

describe('branchedFromIn', () => {
  it('reads the stored post, or nothing', () => {
    expect([branchedFromIn('["T1",3,"b","t"]'), branchedFromIn(null), branchedFromIn(undefined)]).toEqual([{ branchedFrom: { threadID: 'T1', no: 3, board: 'b', title: 't' } }, {}, {}]);
  });
});
