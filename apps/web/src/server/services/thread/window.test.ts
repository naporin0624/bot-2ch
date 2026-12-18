import type { BoardSlug, PostNo, ThreadID } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import type { ChangeRow, PostRecord } from '../../repositories/ports';
import { visibleRecord } from '../write.fixture';
import { ValidationError } from '@bot-2ch/domain/errors';
import { err, ok } from 'neverthrow';
import { cutToThreads, DEFAULT_WINDOW_POSTS, groupChanges, MAX_WINDOW_POSTS, nextAfterOf, nextBeforeOf, nextSeqOf, nextSinceOf, planBodies, planRead, toRange } from './window';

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
  it('keeps each body of at most max_chars whole, however many there are', () => {
    const records = [visibleRecord(1, 'aaaaa'), visibleRecord(2, 'bbbbbbbbbb'), visibleRecord(3, 'ccccc'), visibleRecord(4, 'dd')];

    expect([...planBodies(records, 5)]).toEqual([1, 3, 4]);
    expect([...planBodies(records, 4)]).toEqual([4]);
    expect([...planBodies(records, 10)]).toEqual([1, 2, 3, 4]);
  });

  it('counts code points', () => {
    expect([...planBodies([visibleRecord(1, '😀😀')], 2)]).toEqual([1]);
    expect([...planBodies([visibleRecord(1, '😀😀')], 1)]).toEqual([]);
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

const tooForward = err(new ValidationError([{ path: 'order', message: 'order desc pages backwards: use before_no (after_no / after / until read forwards)' }]));

describe('planRead (window × order)', () => {
  it.each([
    [{ kind: 'after' }, 'asc', 5, ok({ from: 1, to: 1000, limit: 5, fromEnd: false, order: 'asc' })],
    [{ kind: 'after', after: no(10) }, 'asc', 5, ok({ from: 11, to: 1000, limit: 5, fromEnd: false, order: 'asc' })],
    [{ kind: 'before', before: no(10) }, 'asc', 5, ok({ from: 1, to: 9, limit: 5, fromEnd: true, order: 'asc' })],
    [{ kind: 'tail' }, 'asc', undefined, ok({ from: 1, to: 1000, limit: 50, fromEnd: true, order: 'asc' })],
    [{ kind: 'after' }, 'desc', 5, ok({ from: 1, to: 1000, limit: 5, fromEnd: true, order: 'desc' })],
    [{ kind: 'tail' }, 'desc', 5, ok({ from: 1, to: 1000, limit: 5, fromEnd: true, order: 'desc' })],
    [{ kind: 'before', before: no(10) }, 'desc', 5, ok({ from: 1, to: 9, limit: 5, fromEnd: true, order: 'desc' })],
    [{ kind: 'around', around: no(10) }, 'desc', 5, ok({ from: 8, to: 1000, limit: 5, fromEnd: false, order: 'desc' })],
    [{ kind: 'after', after: no(10) }, 'desc', 5, tooForward],
    [{ kind: 'after', until: no(10) }, 'desc', 5, tooForward],
    [{ kind: 'after', after: no(1), until: no(10) }, 'desc', 5, tooForward],
  ] as const)('%j %s limit %s', (window, order, limit, expected) => {
    expect(planRead(window, order, limit)).toEqual(expected);
  });
});

describe('nextAfterOf / nextBeforeOf take the highest and lowest number, whatever the order', () => {
  it.each([
    [[], 5, null, null],
    [[visibleRecord(3)], 5, 3, 3],
    [[visibleRecord(1)], 5, 1, null],
    [[visibleRecord(5)], 5, null, 5],
    [[visibleRecord(2), visibleRecord(3)], 5, 3, 2],
    [[visibleRecord(3), visibleRecord(2)], 5, 3, 2],
    [[visibleRecord(4), visibleRecord(1)], 4, null, null],
  ])('%#', (records, postCount, after, before) => {
    expect(nextAfterOf(records, postCount)).toBe(after);
    expect(nextBeforeOf(records)).toBe(before);
  });
});

describe('cutToThreads (get_updates limit counts threads)', () => {
  const rows = [row(1, 'A', 1), row(2, 'B', 1), row(3, 'A', 2), row(4, 'C', 1), row(5, 'B', 2)];

  it.each([
    [rows, 3, { rows, cut: false }],
    [rows, 5, { rows, cut: false }],
    [rows, 2, { rows: rows.slice(0, 3), cut: true }],
    [rows, 1, { rows: rows.slice(0, 1), cut: true }],
    [[], 1, { rows: [], cut: false }],
  ])('%#', (input, limit, expected) => {
    expect(cutToThreads(input, limit)).toEqual(expected);
  });
});

describe('nextSinceOf', () => {
  it.each([
    [{ rows: [row(3, 'A', 1)], cut: true }, 2, 9, 3],
    [{ rows: [row(3, 'A', 1)], cut: false }, 2, 9, 9],
    [{ rows: [row(3, 'A', 1), row(5, 'A', 2)], cut: false }, 2, 9, 5],
    [{ rows: [], cut: true }, 2, 9, 9],
  ])('%#', (cut, pagePosts, maxSeq, next) => {
    expect(nextSinceOf(cut, pagePosts, maxSeq)).toBe(next);
  });
});
