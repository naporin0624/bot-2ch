import type { BoardSlug, PostNo, ThreadID } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import type { ChangeRow, PostRecord } from '../../repositories/ports';
import { visibleRecord } from '../write.fixture';
import { DEFAULT_WINDOW_POSTS, groupChanges, MAX_WINDOW_POSTS, nextAfterOf, nextSeqOf, planBodies, toRange } from './window';

const no = (n: number) => n as PostNo;

describe('toRange', () => {
  it.each([
    [{ kind: 'after' }, undefined, { from: 1, to: 1000, limit: DEFAULT_WINDOW_POSTS, fromEnd: false }],
    [{ kind: 'after', after: no(10) }, 5, { from: 11, to: 1000, limit: 5, fromEnd: false }],
    [{ kind: 'after', after: no(10), until: no(20) }, 5, { from: 11, to: 20, limit: 5, fromEnd: false }],
    [{ kind: 'before', before: no(10) }, 5, { from: 1, to: 9, limit: 5, fromEnd: true }],
    [{ kind: 'around', around: no(10) }, 5, { from: 8, to: 1000, limit: 5, fromEnd: false }],
    [{ kind: 'around', around: no(10) }, 4, { from: 8, to: 1000, limit: 4, fromEnd: false }],
    [{ kind: 'around', around: no(2) }, 10, { from: 1, to: 1000, limit: 10, fromEnd: false }],
    [{ kind: 'tail' }, 7, { from: 1, to: 1000, limit: 7, fromEnd: true }],
    [{ kind: 'tail' }, 1000, { from: 1, to: 1000, limit: MAX_WINDOW_POSTS, fromEnd: true }],
    [{ kind: 'tail' }, MAX_WINDOW_POSTS, { from: 1, to: 1000, limit: MAX_WINDOW_POSTS, fromEnd: true }],
  ] as const)('%j limit %s → %j', (window, limit, range) => {
    expect(toRange(window, limit)).toEqual(range);
  });

  it('defaults to 50 posts, at most 100', () => {
    expect([DEFAULT_WINDOW_POSTS, MAX_WINDOW_POSTS]).toEqual([50, 100]);
  });
});

const deleted = (n: number): PostRecord => ({ threadID: 'T' as ThreadID, no: no(n), createdAt: 0, state: { kind: 'deleted', deletedAt: 1, reason: 'x' } });

describe('planBodies', () => {
  it('keeps bodies whole while they fit, and charges excerpts for the rest', () => {
    // bodies: 5, 10 (excerpt 3), 5, 2 chars
    const records = [visibleRecord(1, 'aaaaa'), visibleRecord(2, 'bbbbbbbbbb'), visibleRecord(3, 'ccccc'), visibleRecord(4, 'dd')];

    expect([...planBodies(records, 12)]).toEqual([1]);
    expect([...planBodies(records, 13)]).toEqual([1, 3]);
    expect([...planBodies(records, 15)]).toEqual([1, 2]);
    expect([...planBodies(records, 100)]).toEqual([1, 2, 3, 4]);
  });

  it('fits a body of exactly the budget', () => {
    expect([...planBodies([visibleRecord(1, 'abc')], 3)]).toEqual([1]);
    expect([...planBodies([visibleRecord(1, 'abc')], 2)]).toEqual([]);
  });

  it('never lets the budget go negative after an excerpt', () => {
    expect([...planBodies([visibleRecord(1, 'abcdef'), visibleRecord(2, '')], 1)]).toEqual([2]);
  });

  it('counts the excerpt in code points', () => {
    // excerpt '😀😀😀' is 3 code points; 4 - 3 leaves 1 for 'z'
    expect([...planBodies([visibleRecord(1, '😀😀😀😀😀'), visibleRecord(2, 'z')], 4)]).toEqual([2]);
  });

  it('skips deleted posts', () => {
    expect([...planBodies([deleted(1), visibleRecord(2, 'ab')], 2)]).toEqual([2]);
  });
});

describe('nextAfterOf', () => {
  it.each([
    [[], 5, null],
    [[visibleRecord(3)], 5, 3],
    [[visibleRecord(5)], 5, null],
    [[visibleRecord(4), visibleRecord(5)], 6, 5],
  ])('%#', (records, postCount, next) => {
    expect(nextAfterOf(records, postCount)).toBe(next);
  });
});

const row = (seq: number, thread: string, n: number): ChangeRow => ({ seq, threadID: thread as ThreadID, board: 'b' as BoardSlug, title: `t-${thread}`, no: no(n) });

describe('groupChanges', () => {
  it('counts posts per thread and orders by the latest activity', () => {
    expect(groupChanges([row(1, 'A', 3), row(2, 'B', 1), row(3, 'A', 4), row(4, 'C', 9)])).toEqual([
      { threadID: 'C', board: 'b', title: 't-C', lastNo: 9, newCount: 1 },
      { threadID: 'A', board: 'b', title: 't-A', lastNo: 4, newCount: 2 },
      { threadID: 'B', board: 'b', title: 't-B', lastNo: 1, newCount: 1 },
    ]);
  });

  it('is empty without rows', () => {
    expect(groupChanges([])).toEqual([]);
  });
});

describe('nextSeqOf', () => {
  it.each([
    [[], 2, 9, 9],
    [[row(3, 'A', 1)], 2, 9, 9],
    [[row(3, 'A', 1), row(5, 'A', 2)], 2, 9, 5],
    [[row(3, 'A', 1), row(5, 'A', 2)], 3, 9, 9],
    [[], 0, 4, 4],
    [[row(3, 'A', 1), row(5, 'A', 2), row(6, 'B', 1)], 3, 9, 6],
  ])('%#', (rows, limit, maxSeq, next) => {
    expect(nextSeqOf(rows, limit, maxSeq)).toBe(next);
  });
});
