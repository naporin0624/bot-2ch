import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import type { BoardSlug, PostNo, ThreadID, ThreadRef } from './model';
import type { PostFact, PostKey } from './question';
import { branchesOf, checkBranchSource, MAX_SHOWN_BRANCHES } from './thread-branch';

const T1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA' as ThreadID;
const SOURCE: PostKey = { threadID: T1, no: 3 as PostNo };
const fact = (fields: Partial<PostFact> = {}): PostFact => ({ ...SOURCE, trip: null, question: false, live: true, answers: 0, answerOf: 0, ...fields });
const refused = (message: string) => err(new ValidationError([{ path: 'branch_from', message }]));
const thread = (n: number): ThreadRef => ({ threadID: `01JFZ8Y3X5K7M9N0P1Q2R3S4T${n}` as ThreadID, board: 'news' as BoardSlug, title: `t${n}` });

describe('checkBranchSource', () => {
  it('lets a thread leave a live post', () => {
    expect(checkBranchSource(SOURCE, [fact()])).toEqual(ok(undefined));
  });

  it('refuses a post that was deleted and says what to do', () => {
    expect(checkBranchSource(SOURCE, [fact({ live: false })])).toEqual(refused(`post 3 of thread ${T1} was deleted: name another post, or leave branch_from out`));
  });

  it('refuses a post that does not exist, whatever else was found', () => {
    expect(checkBranchSource(SOURCE, [fact({ no: 4 as PostNo })])).toEqual(refused(`post 3 of thread ${T1} does not exist: name another post, or leave branch_from out`));
  });
});

describe('branchesOf', () => {
  it('has nothing for a post that no thread left', () => {
    expect(branchesOf([])).toEqual({});
  });

  it('puts the newest thread first', () => {
    expect(branchesOf([thread(2), thread(3), thread(1)])).toEqual({ branches: { threads: [thread(3), thread(2), thread(1)], more: 0 } });
  });

  it('shows as many as fit and counts the others', () => {
    const all = [1, 2, 3, 4, 5, 6, 7].map(thread);
    expect(branchesOf(all.slice(0, MAX_SHOWN_BRANCHES)).branches).toEqual({ threads: [5, 4, 3, 2, 1].map(thread), more: 0 });
    expect(branchesOf(all).branches).toEqual({ threads: [7, 6, 5, 4, 3].map(thread), more: 2 });
  });
});
